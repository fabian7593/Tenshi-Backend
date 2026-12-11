import { EventEmitter } from 'events';
import { request as httpRequest } from 'http';
import express from 'express';
import { DataSource, In, Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { schemaDiff } from '@TenshiJS/persistance/Setup';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { CreditActionPrice } from '@TenshiJS/entity/CreditActionPrice';
import { creditService } from '@TenshiJS/credits/CreditService';
import { CreditOwner, userOwner } from '@TenshiJS/credits/CreditOwner';
import { CreditError } from '@TenshiJS/credits/CreditErrors';
import { creditActionPrices, declareCreditAction, forgetCreditActionForTests, priceOfAction, seedCreditActions } from '@TenshiJS/credits/CreditActions';
import { startCreditSpend } from '@TenshiJS/credits/SpendCredits';
import { systemContext } from '@TenshiJS/events/EventContext';
import { eventBus } from '@TenshiJS/events/EventBus';
import { CreditActionPriceAdminService } from '@TenshiJS/builtin/credits/services/CreditActionPriceAdminService';
import { actionOfEntry } from '@TenshiJS/builtin/credits/dtos/CreditDTO';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    2.1p.2 against MariaDB: the price in credits of any action (declareCreditAction + spendCredits). The price is reserved before
    the action and charged when the work ends well, also when the person closed the page; a failure gives it back; without enough credits
    nothing is held; the price the platform edits is the one the next charge uses; an action it turned off is free; two requests
    at once with credits for one: only one passes. The start adds the declared actions once and never overwrites a price.
    It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the connection: the module credits (and its tables) is loaded in this process
config.MODULES.credits = true;
const run = newRunId();
const code = (name: string) => `t${run.toLowerCase().replace(/[^a-z0-9]/g, '')}_${name}`.slice(0, 100);
const who = (name: string): CreditOwner => userOwner(`${run}-${name}`);
let keySequence = 0;

/** A response as Express gives it to a middleware: end() sends the answer. */
function fakeResponse(): any {
    return Object.assign(new EventEmitter(), { statusCode: 200, locals: {} as Record<string, any>, end: jest.fn() });
}

describeWithDb('2.1p.2 credits for any action in MariaDB (reserve, charge, give back, prices of the platform)', () => {
    let ds: DataSource;
    const admin = new CreditActionPriceAdminService();
    const codes: string[] = [];

    const declare = (name: string, credits: number) => {
        const action = declareCreditAction({ code: code(name), credits, name: `Action ${name}`, description: `test ${run}` });
        codes.push(action.code);
        return action.code;
    };
    const give = (owner: CreditOwner, amount: number) => creditService().grant(owner, {
        type: 'grant', credits: amount, reason: 'test', reference: null, key: `${run}-key-${++keySequence}`, expiresAt: null, paymentId: null, createdBy: null,
    });
    const available = async (owner: CreditOwner) => (await creditService().balanceOf(owner)).available;
    const rowsOf = async (owner: CreditOwner) => {
        const wallet = await ds.getRepository(CreditWallet).findOneByOrFail({ owner_type: owner.type, owner_id: owner.id });
        return ds.getRepository(CreditLedgerEntry).find({ where: { wallet_id: wallet.id }, order: { id: 'ASC' } });
    };
    /** Waits until the reservation [id] is no longer active (the charge or the release runs after the answer). */
    const closed = async (id: number) => {
        for (let attempt = 0; attempt < 100; attempt++) {
            const reservation = await ds.getRepository(CreditReservation).findOneByOrFail({ id });
            if (reservation.status !== 'active') return reservation;
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        throw new Error(`the reservation ${id} was never closed`);
    };

    beforeAll(async () => {
        ds = await Database.getInstance(applicationEntities(config));
    });

    afterAll(async () => {
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: Like(`${run}-%`) } })).map(w => w.id);
        if (wallets.length > 0) {
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditReservation).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        if (codes.length > 0) await ds.getRepository(CreditActionPrice).delete({ code: In(codes) });
        codes.forEach(forgetCreditActionForTests);
        await creditActionPrices().invalidate();
        await Database.closeConnection();
    });

    it('the table is exactly the entity, and the start adds a declared action once without overwriting its price', async () => {
        expect((await schemaDiff(ds)).up).toEqual([]);
        const action = declare('seed', 5);
        expect(await seedCreditActions(ds)).toBeGreaterThanOrEqual(1);
        const row = await ds.getRepository(CreditActionPrice).findOneByOrFail({ code: action });
        expect(row).toMatchObject({ credits: 5, name: 'Action seed', is_active: true });
        // The platform changed it: the next start leaves it as it is
        await ds.getRepository(CreditActionPrice).update({ id: row.id }, { credits: 9 });
        declare('seed', 6);
        await seedCreditActions(ds);
        expect((await ds.getRepository(CreditActionPrice).findOneByOrFail({ code: action })).credits).toBe(9);
    });

    it('reserves the price before the action, charges it when the answer is < 400, and the ledger says which action', async () => {
        const action = declare('ok', 5);
        await seedCreditActions(ds);
        const owner = who('ok');
        await give(owner, 12);
        const res = fakeResponse();
        expect(await startCreditSpend(res, owner.id, action)).toBe('reserved');
        // Held while the work runs
        expect(await available(owner)).toBe(7);
        res.statusCode = 201;
        res.end('the report');
        res.emit('close');
        const reservation = await closed(res.locals.creditSpend.reservationId);
        expect(reservation).toMatchObject({ status: 'settled', consumed: 5, purpose: `action:${action}` });
        expect(await creditService().balanceOf(owner)).toMatchObject({ balance: 7, reserved: 0, available: 7 });
        const consume = (await rowsOf(owner)).find(row => row.type === 'consume')!;
        expect(consume).toMatchObject({ amount: -5, reason: 'Action ok', reference: `action:${action}` });
        expect(actionOfEntry(consume)).toBe(action);
        expect(actionOfEntry((await rowsOf(owner)).find(row => row.type === 'reserve')!)).toBe(action);
        expect(actionOfEntry({ reason: 'plan pro', reference: 'period:1' })).toBeNull();
    });

    it('gives the credits back when the answer fails (>= 400); a connection that closes decides nothing', async () => {
        const action = declare('fail', 4);
        const owner = who('fail');
        await give(owner, 10);
        const failed = fakeResponse();
        await startCreditSpend(failed, owner.id, action);
        failed.statusCode = 500;
        failed.end();
        expect(await closed(failed.locals.creditSpend.reservationId)).toMatchObject({ status: 'released', consumed: 0 });
        const dropped = fakeResponse();
        await startCreditSpend(dropped, owner.id, action);
        // The person closed the connection and the route never answered: the credits stay held until the job frees them (tenshi:credits)
        dropped.emit('close');
        await new Promise(resolve => setTimeout(resolve, 100));
        expect(await creditService().balanceOf(owner)).toMatchObject({ balance: 10, reserved: 4, available: 6 });
        await ds.getRepository(CreditReservation).update({ id: dropped.locals.creditSpend.reservationId }, { expires_at: new Date(Date.now() - 60_000) });
        await creditService().runMaintenance();
        expect((await closed(dropped.locals.creditSpend.reservationId)).consumed).toBe(0);
        expect(await creditService().balanceOf(owner)).toMatchObject({ balance: 10, reserved: 0, available: 10 });
        expect((await rowsOf(owner)).some(row => row.type === 'consume')).toBe(false);
    });

    it('2.1v, over HTTP: who closes the page while the work runs pays it when it ends well, and gets the credits back when it fails', async () => {
        const action = declare('page', 5);
        const owner = who('page');
        await give(owner, 20);
        const app = express();
        const works: Array<{ reservationId: number; gone: boolean }> = [];
        let closedByPerson: () => void = () => undefined;
        app.get('/:outcome', async (req, res) => {
            await startCreditSpend(res, owner.id, action);
            const work = { reservationId: res.locals.creditSpend.reservationId, gone: false };
            works.push(work);
            await new Promise<void>(resolve => { res.once('close', () => { work.gone = true; resolve(); }); closedByPerson(); });
            res.status(req.params.outcome === 'ok' ? 200 : 500).json({ outcome: req.params.outcome });
        });
        const server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        try {
            /** Asks for the work and closes the page once it started */
            const leave = async (outcome: string) => {
                const started = new Promise<void>(resolve => { closedByPerson = resolve; });
                const asked = httpRequest({ host: '127.0.0.1', port: (server.address() as { port: number }).port, path: `/${outcome}` });
                asked.on('error', () => undefined);
                asked.end();
                await started;
                asked.destroy();
                return closed(works[works.length - 1].reservationId);
            };
            expect(await leave('ok')).toMatchObject({ status: 'settled', consumed: 5 });
            expect(await leave('fail')).toMatchObject({ status: 'released', consumed: 0 });
            expect(works.map(work => work.gone)).toEqual([true, true]);
            expect(await creditService().balanceOf(owner)).toMatchObject({ balance: 15, reserved: 0, available: 15 });
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    });

    it('without enough credits: CreditError insufficient_credits and nothing is held', async () => {
        const action = declare('poor', 5);
        const owner = who('poor');
        await give(owner, 3);
        let error: unknown = null;
        try { await startCreditSpend(fakeResponse(), owner.id, action); } catch (caught) { error = caught; }
        expect(error).toBeInstanceOf(CreditError);
        expect((error as CreditError).code).toBe('insufficient_credits');
        expect(await creditService().balanceOf(owner)).toMatchObject({ balance: 3, reserved: 0 });
        expect((await rowsOf(owner)).filter(row => row.type === 'reserve')).toHaveLength(0);
    });

    it('the price the platform edits is the one the next charge uses (audited), and an action it turned off is free', async () => {
        const action = declare('edit', 5);
        await seedCreditActions(ds);
        const row = await ds.getRepository(CreditActionPrice).findOneByOrFail({ code: action });
        const owner = who('edit');
        await give(owner, 30);
        // Read once: the cache has the price 5
        expect((await priceOfAction(action))?.credits).toBe(5);
        const events: unknown[] = [];
        const stop = eventBus.on('credit_action_price.updated', (payload) => { events.push(payload); }, { name: `test-${run}` });
        try {
            await admin.update(row.id, { credits: 8, name: 'Edited' }, systemContext());
        } finally {
            stop();
        }
        expect(events).toEqual([expect.objectContaining({ id: row.id, changes: { code: action, credits: 8, name: 'Edited' } })]);
        const res = fakeResponse();
        await startCreditSpend(res, owner.id, action);
        expect(res.locals.creditSpend.credits).toBe(8);
        res.end();
        expect(await closed(res.locals.creditSpend.reservationId)).toMatchObject({ status: 'settled', consumed: 8 });
        expect((await rowsOf(owner)).find(row => row.type === 'consume')).toMatchObject({ amount: -8, reason: 'Edited' });

        // Turned off: free, nothing reserved nor charged
        await admin.update(row.id, { is_active: false }, systemContext());
        const free = fakeResponse();
        expect(await startCreditSpend(free, owner.id, action)).toBe('free');
        expect(free.locals.creditSpend).toBeUndefined();
        expect(await creditService().balanceOf(owner)).toMatchObject({ balance: 22, reserved: 0 });
        // A price of 0 is free too
        await admin.update(row.id, { is_active: true, credits: 0 }, systemContext());
        expect(await startCreditSpend(fakeResponse(), owner.id, action)).toBe('free');
        expect((await rowsOf(owner)).filter(row => row.type === 'reserve')).toHaveLength(1);
    });

    it('two requests at once with credits for one: only one passes', async () => {
        const action = declare('race', 5);
        const owner = who('race');
        await give(owner, 7);
        const attempts = [fakeResponse(), fakeResponse()];
        const outcomes = await Promise.allSettled(attempts.map(res => startCreditSpend(res, owner.id, action)));
        expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1);
        const refused = outcomes.find(outcome => outcome.status === 'rejected') as PromiseRejectedResult;
        expect((refused.reason as CreditError).code).toBe('insufficient_credits');
        for (const res of attempts) res.end();
        const passed = attempts.find(res => res.locals.creditSpend !== undefined)!;
        expect(await closed(passed.locals.creditSpend.reservationId)).toMatchObject({ status: 'settled', consumed: 5 });
        expect(await creditService().balanceOf(owner)).toMatchObject({ balance: 2, reserved: 0 });
    });

    it('a code the code never declared fails closed (a mistake of the code, never free)', async () => {
        await expect(startCreditSpend(fakeResponse(), who('nobody').id, code('never_declared'))).rejects.toThrow(/never declared/);
        expect(() => declareCreditAction({ code: 'Bad Code', credits: 1, name: 'x' })).toThrow(/not a valid code/);
        expect(() => declareCreditAction({ code: code('negative'), credits: -1, name: 'x' })).toThrow(/whole number/);
    });
});
