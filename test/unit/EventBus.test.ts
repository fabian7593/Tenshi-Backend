import { EventBus } from '@TenshiJS/events/EventBus';
import { eventContextOf, systemContext } from '@TenshiJS/events/EventContext';
import { createdChanges, entitySnapshot, updatedChanges } from '@TenshiJS/events/EntityChanges';
import { isSensitiveField, maskSensitiveFields, DEFAULT_MASK_FIELDS } from '@TenshiJS/utils/sensitiveFields';

interface TestEvents {
    'thing.done': { id: number };
    'other.done': { name: string };
}

describe('EventBus: typed, sync and async subscribers, errors never escape', () => {
    it('waits for sync subscribers in order and runs async ones after publish returns', async () => {
        const bus = new EventBus<TestEvents>(() => undefined);
        const order: string[] = [];
        bus.on('thing.done', async (event) => { await new Promise(r => setTimeout(r, 5)); order.push(`sync1:${event.id}`); });
        bus.on('thing.done', (event) => { order.push(`sync2:${event.id}`); });
        bus.on('thing.done', (event) => { order.push(`async:${event.id}`); }, { mode: 'async' });

        await bus.publish('thing.done', { id: 7 });
        expect(order).toEqual(['sync1:7', 'sync2:7']);
        await bus.drain();
        expect(order).toEqual(['sync1:7', 'sync2:7', 'async:7']);
    });

    it('reports the error of a subscriber and still runs the others', async () => {
        const errors: Array<[string, string, string]> = [];
        const bus = new EventBus<TestEvents>((event, name, error: any) => { errors.push([event, name, error.message]); });
        const seen: number[] = [];
        bus.on('thing.done', () => { throw new Error('boom'); }, { name: 'broken' });
        bus.on('thing.done', (event) => { seen.push(event.id); });
        bus.on('thing.done', async () => { throw new Error('late boom'); }, { name: 'broken-async', mode: 'async' });

        await expect(bus.publish('thing.done', { id: 1 })).resolves.toBeUndefined();
        await bus.drain();
        expect(seen).toEqual([1]);
        expect(errors).toEqual(expect.arrayContaining([['thing.done', 'broken', 'boom'], ['thing.done', 'broken-async', 'late boom']]));
    });

    it('a reporter that fails is swallowed too', async () => {
        const bus = new EventBus<TestEvents>(() => { throw new Error('reporter down'); });
        bus.on('thing.done', () => { throw new Error('boom'); });
        await expect(bus.publish('thing.done', { id: 1 })).resolves.toBeUndefined();
    });

    it('replaces a subscriber with the same name, unsubscribes, counts and clears', async () => {
        const bus = new EventBus<TestEvents>(() => undefined);
        const calls: string[] = [];
        bus.on('other.done', () => { calls.push('first'); }, { name: 'audit' });
        bus.on('other.done', () => { calls.push('second'); }, { name: 'audit' });
        const unsubscribe = bus.on('other.done', () => { calls.push('third'); });
        expect(bus.listenerCount('other.done')).toBe(2);
        await bus.publish('other.done', { name: 'x' });
        expect(calls).toEqual(['second', 'third']);
        unsubscribe();
        bus.off('other.done', 'audit');
        expect(bus.listenerCount('other.done')).toBe(0);
        bus.on('thing.done', () => undefined);
        bus.clear();
        expect(bus.listenerCount('thing.done')).toBe(0);
        // Publishing without subscribers is fine
        await expect(bus.publish('thing.done', { id: 2 })).resolves.toBeUndefined();
        expect(() => bus.on('thing.done', 'not a function' as any)).toThrow(/must be a function/);
    });

    it('drain gives up at its timeout', async () => {
        const bus = new EventBus<TestEvents>(() => undefined);
        bus.on('thing.done', () => new Promise(r => setTimeout(r, 200)), { mode: 'async' });
        await bus.publish('thing.done', { id: 1 });
        const started = Date.now();
        await bus.drain(20);
        expect(Date.now() - started).toBeLessThan(150);
        await bus.drain();
    });
});

describe('event context', () => {
    it('takes the user, IP and request id of the request; the system context is empty', () => {
        const res: any = { locals: { jwtData: { id: 5, role: 'ADMIN' }, ipAddress: '203.0.113.9', requestId: 'req-12345678' } };
        expect(eventContextOf(res)).toEqual({ actorId: '5', actorRole: 'ADMIN', ipAddress: '203.0.113.9', requestId: 'req-12345678' });
        expect(eventContextOf({ locals: {} } as any, 'u-1')).toEqual({ actorId: 'u-1', actorRole: null, ipAddress: null, requestId: null });
        expect(eventContextOf(null)).toEqual(systemContext());
    });
});

describe('sensitive fields and entity changes', () => {
    it('masks by "contains" and by prefix with "*", ignoring case', () => {
        expect(isSensitiveField('password')).toBe(true);
        expect(isSensitiveField('New_Password')).toBe(true);
        expect(isSensitiveField('forgot_password_token')).toBe(true);
        expect(isSensitiveField('client_secret')).toBe(true);
        expect(isSensitiveField('two_factor_enabled')).toBe(true);
        expect(isSensitiveField('first_name')).toBe(false);
        expect(isSensitiveField('anything', ['', '  '])).toBe(false);
        expect(DEFAULT_MASK_FIELDS).toContain('two_factor_*');
    });

    it('masks at any depth, keeps nulls, turns dates into text and cuts cycles', () => {
        const cyclic: any = { name: 'x' };
        cyclic.self = cyclic;
        const masked = maskSensitiveFields({
            email: 'ana@example.com', password: 'secret!', profile: { api_key: 'k', city: 'San José' },
            list: [{ token: 't' }], none: null, when: new Date('2026-01-02T03:04:05Z'), fn: () => 1,
            bytes: Buffer.from('abc'), cyclic, bad: new Date('nope'),
        });
        expect(masked).toEqual({
            email: 'ana@example.com', password: '***', profile: { api_key: '***', city: 'San José' },
            list: [{ token: '***' }], none: null, when: '2026-01-02T03:04:05.000Z', bytes: '[3 bytes]',
            cyclic: { name: 'x', self: '[circular]' }, bad: null,
        });
    });

    it('describes a new entity and the fields that changed (masked), relations as their id', () => {
        expect(entitySnapshot(null)).toEqual({});
        expect(createdChanges({ id: 1, name: 'a', password: 'h', owner: { id: 'u1', name: 'x' }, extra: undefined }))
            .toEqual({ id: 1, name: 'a', password: '***', owner: 'u1' });
        const changes = updatedChanges(
            { id: 1, name: 'a', price: '10.5', password: 'old', when: new Date('2026-01-01T00:00:00Z') },
            { id: 1, name: 'b', price: 10.5, password: 'new', when: new Date('2026-01-01T00:00:00Z'), added: true });
        expect(changes).toEqual({ name: { from: 'a', to: 'b' }, password: '***', added: { from: null, to: true } });
    });
});
