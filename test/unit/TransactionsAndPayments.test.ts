import { AsyncLocalStorage } from 'async_hooks';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { EventBus } from '@TenshiJS/events/EventBus';
import { currentTransaction, outsideTransaction, runAfterCommit, runAfterEnd, runInTransactionScope, TransactionScope } from '@TenshiJS/persistance/TransactionScope';
import { isInTransaction, isLockConflict, TransactionConflictError } from '@TenshiJS/persistance/Transaction';
import { IDEMPOTENCY_KEY_MAX_LENGTH, requestHash, requireIdempotencyKey } from '@TenshiJS/payments/PaymentService';
import { PaymentError } from '@TenshiJS/payments/PaymentErrors';
import RequestHandlerBuilder from '@TenshiJS/generics/RequestHandler/RequestHandlerBuilder';
import { runRequestTransaction } from '@TenshiJS/generics/RequestHandler/RequestTransaction';
import { answerRuleError } from '@TenshiJS/errors/answerRuleError';
import { PAYMENT_RULES } from '@TenshiJS/builtin/payments/utils/PaymentErrorRules';
import { allowedUdcTypes, udcBodyProblem, udcRowProblem, UDC_METADATA_MAX_BYTES } from '@TenshiJS/builtin/udc/validations/UdcValidations';
import '@index/appModules';

/*
    without a database: the transaction in course (scope, events after the commit, lock
    conflicts), the idempotency of the payments, the UDC types and the routes that are not
    transactional.
*/

const config = ConfigManager.getInstance().getConfig();

/** A scope with a fake manager (only what the scope keeps). */
function fakeScope(): TransactionScope {
    return { manager: { queryRunner: { isTransactionActive: true } } as any, afterCommit: [], lockConflict: false };
}

describe('the transaction in course', () => {
    it('is kept across awaits, and outsideTransaction() leaves it', async () => {
        const scope = fakeScope();
        expect(currentTransaction()).toBeNull();
        await runInTransactionScope(scope, async () => {
            await new Promise(resolve => setTimeout(resolve, 1));
            expect(currentTransaction()).toBe(scope);
            await outsideTransaction(async () => { expect(currentTransaction()).toBeNull(); });
            expect(currentTransaction()).toBe(scope);
        });
        expect(currentTransaction()).toBeNull();
    });

    it('runAfterCommit keeps the work inside a transaction and says no outside of one', () => {
        expect(runAfterCommit(() => undefined)).toBe(false);
        const scope = fakeScope();
        runInTransactionScope(scope, () => { expect(runAfterCommit(() => 'later')).toBe(true); });
        expect(scope.afterCommit).toHaveLength(1);
    });

    it('runAfterEnd keeps the work only when somebody will run it, and runs it outside with the context of who asked', async () => {
        expect(runAfterEnd(() => undefined)).toBe(false);
        // A transaction that is not one of withTransaction, and one that ended already: the caller does it now
        runInTransactionScope(fakeScope(), () => { expect(runAfterEnd(() => undefined)).toBe(false); });
        const ended = { ...fakeScope(), manager: { queryRunner: { isTransactionActive: false } } as any, afterEnd: [] };
        runInTransactionScope(ended, () => { expect(runAfterEnd(() => undefined)).toBe(false); });
        const scope: TransactionScope = { ...fakeScope(), afterEnd: [] };
        const who = new AsyncLocalStorage<string>();
        const ran: unknown[] = [];
        runInTransactionScope(scope, () => who.run('ana', () => { expect(runAfterEnd(() => ran.push(who.getStore(), currentTransaction()))).toBe(true); }));
        expect(ran).toEqual([]);
        for (const task of scope.afterEnd!) await task();
        expect(ran).toEqual(['ana', null]);
    });

    it('an event published inside a transaction waits for the commit', async () => {
        const bus = new EventBus<any>();
        const heard: string[] = [];
        bus.on('thing', (payload: any) => { heard.push(payload.id); });
        const scope = fakeScope();
        await runInTransactionScope(scope, async () => { await bus.publish('thing', { id: 'inside' }); });
        expect(heard).toEqual([]);
        for (const task of scope.afterCommit) await task();
        expect(heard).toEqual(['inside']);
        await bus.publish('thing', { id: 'outside' });
        expect(heard).toEqual(['inside', 'outside']);
    });

    it('a subscriber whose isActive throws is skipped', async () => {
        const bus = new EventBus<any>();
        const heard: string[] = [];
        bus.on('thing', () => { heard.push('x'); }, { isActive: () => { throw new Error('broken'); } });
        await bus.publish('thing', {});
        expect(heard).toEqual([]);
    });

    it('knows the errors of deadlocks and lock timeouts of every engine', () => {
        expect(isLockConflict({ code: 'ER_LOCK_DEADLOCK' })).toBe(true);
        expect(isLockConflict({ code: 'ER_LOCK_WAIT_TIMEOUT' })).toBe(true);
        expect(isLockConflict({ driverError: { errno: 1213 } })).toBe(true);
        expect(isLockConflict({ errno: 1205 })).toBe(true);
        // "Record has changed since last read" (MariaDB, innodb_snapshot_isolation)
        expect(isLockConflict({ errno: 1020 })).toBe(true);
        expect(isLockConflict({ driverError: { errno: 1020 } })).toBe(true);
        expect(isLockConflict({ code: '40P01' })).toBe(true);
        expect(isLockConflict({ number: 1205 })).toBe(true);
        expect(isLockConflict(new TransactionConflictError())).toBe(true);
        expect(isLockConflict({ code: 'ER_DUP_ENTRY', errno: 1062 })).toBe(false);
        expect(isLockConflict(null)).toBe(false);
        expect(isInTransaction(null)).toBe(false);
        expect(isInTransaction({ queryRunner: { isTransactionActive: true } } as any)).toBe(true);
    });

    it('a route that is not transactional just runs (no transaction is opened)', async () => {
        const res: any = { locals: {} };
        const handler = new RequestHandlerBuilder(res, {} as any).setMethod('plain').build();
        expect(handler.getTransactional()).toBeNull();
        await expect(runRequestTransaction(handler, async () => 'done')).resolves.toBe('done');
        const transactional = new RequestHandlerBuilder(res, {} as any).transactional({ retries: 1 }).build();
        expect(transactional.getTransactional()).toEqual({ retries: 1 });
        // A request handler of the tests without the method (an object made by hand) is not transactional
        await expect(runRequestTransaction({ getResponse: () => res } as any, async () => 'plain')).resolves.toBe('plain');
    });
});

describe('payments without double charges', () => {
    it('requires an Idempotency-Key of 1 to 100 characters', () => {
        expect(requireIdempotencyKey(' key-1 ')).toBe('key-1');
        for (const bad of [undefined, null, '', '   ', 'x'.repeat(IDEMPOTENCY_KEY_MAX_LENGTH + 1)]) {
            expect(() => requireIdempotencyKey(bad as any)).toThrow(expect.objectContaining({ code: 'idempotency_key_required' }));
        }
    });

    it('the hash of a request does not depend on the order of its fields, and changes with any value', () => {
        const hash = requestHash({ amount: 700, plan: 'pro', provider: 'fake' });
        expect(hash).toMatch(/^[0-9a-f]{64}$/);
        expect(requestHash({ provider: 'fake', plan: 'pro', amount: 700 })).toBe(hash);
        expect(requestHash({ amount: 701, plan: 'pro', provider: 'fake' })).not.toBe(hash);
        expect(requestHash({ amount: 700, plan: 'pro', provider: 'fake', extra: undefined })).toBe(requestHash({ amount: 700, plan: 'pro', provider: 'fake', extra: null }));
    });

    it('answers 400 without the key and 422 for the same key with another request', async () => {
        const answers: Array<[string, string]> = [];
        const httpExec: any = {
            dynamicError: (status: string, key: string) => { answers.push([status, key]); return key; },
            dynamicErrorMessageDirectly: (status: string, text: string) => { answers.push([status, text]); return text; },
            generalError: () => 'general',
        };
        await answerRuleError(httpExec, new PaymentError('idempotency_key_required', 'x'), PAYMENT_RULES, { method: 'm', controller: 'c' });
        await answerRuleError(httpExec, new PaymentError('idempotency_key_reused', 'x'), PAYMENT_RULES, { method: 'm', controller: 'c' });
        expect(answers).toEqual([['VALIDATIONS', 'IDEMPOTENCY_KEY_REQUIRED'], ['UNPROCESSABLE_ENTITY', 'IDEMPOTENCY_KEY_REUSED']]);
    });

    it('says whether something may have been charged when the provider fails', async () => {
        const answers: unknown[] = [];
        const httpExec: any = { dynamicErrorMessageDirectly: (status: string, _text: string, data: unknown) => { answers.push([status, data]); }, generalError: () => 'general' };
        for (const code of ['provider_error', 'provider_unavailable', 'not_configured'] as const) {
            await answerRuleError(httpExec, new PaymentError(code, 'details for the log'), PAYMENT_RULES, { method: 'm', controller: 'c' });
        }
        expect(answers).toEqual([
            ['BAD_GATEWAY', { reason: 'provider_refused' }],
            ['BAD_GATEWAY', { reason: 'provider_unavailable' }],
            ['SERVICE_UNAVAILABLE', { reason: 'provider_not_configured' }],
        ]);
    });
});

describe('the types of the UDC lists', () => {
    const modules = config.MODULES;

    it('are the types of the modules that are on plus UDC.TYPES', () => {
        expect(allowedUdcTypes()).toEqual(expect.arrayContaining(['CATEGORY', 'REGION', 'REASON', 'REFUND_REASON']));
        const wasOn = modules.payments;
        modules.payments = false;
        try {
            // The module payments is off: its type is not offered (its rows are kept)
            expect(allowedUdcTypes()).not.toContain('REFUND_REASON');
        } finally {
            modules.payments = wasOn;
        }
        expect(allowedUdcTypes()).toEqual([...allowedUdcTypes()].sort());
    });

    it('checks the type and the metadata of one row or of a list', () => {
        expect(udcRowProblem({ code: 'a', type: 'CATEGORY', metadata: { color: 'red' } })).toBeNull();
        expect(udcRowProblem({ code: 'a', type: null, metadata: null })).toBeNull();
        expect(udcRowProblem({ code: 'a' })).toBeNull();
        expect(udcRowProblem(null)).toBeNull();
        expect(udcRowProblem({ type: 'EVENT_TYPES' })).toBe('UDC_TYPE_UNKNOWN');
        expect(udcRowProblem({ type: 'CATEGORY', metadata: [1, 2] })).toBe('UDC_METADATA_INVALID');
        expect(udcRowProblem({ type: 'CATEGORY', metadata: 'text' })).toBe('UDC_METADATA_INVALID');
        expect(udcRowProblem({ metadata: { big: 'x'.repeat(UDC_METADATA_MAX_BYTES) } })).toBe('UDC_METADATA_INVALID');
        expect(udcBodyProblem([{ type: 'CATEGORY' }, { type: 'NOPE' }])).toBe('UDC_TYPE_UNKNOWN');
        expect(udcBodyProblem({ ids: [1, 2], type: 'REGION' })).toBeNull();
    });
});
