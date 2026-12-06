import { STRATEGY_HELP, chooseStrategy, parseStrategy } from '@TenshiJS/tenancy/TenancyStrategy';
import { defineModule } from '@TenshiJS/modules/defineModule';
import { ModuleRegistry } from '@TenshiJS/modules/ModuleRegistry';

/*
    The choice of the strategy of tenancy:to-multi (--strategy, the question of a terminal, the stop of a script without
    one) and the `ownedBy` of a tenant entity in defineModule.
*/

class Order {}
class Line {}
class Other {}

describe('tenancy:to-multi: the choice of the strategy', () => {
    const never = async (): Promise<string> => { throw new Error('it must not ask'); };

    it('--strategy is shared or per-user; anything else lists the valid values', () => {
        expect(parseStrategy(null)).toBeNull();
        expect(parseStrategy('shared')).toBe('shared');
        expect(parseStrategy(' Per-User ')).toBe('per-user');
        expect(() => parseStrategy('each')).toThrow(/--strategy=shared or --strategy=per-user/);
    });

    it('with --strategy it does not ask, even in a terminal', async () => {
        expect(await chooseStrategy('per-user', { interactive: true, ask: never })).toBe('per-user');
    });

    it('without a terminal and without --strategy it stops and says both options; nothing is asked', async () => {
        await expect(chooseStrategy(null, { interactive: false, ask: never })).rejects.toThrow(/--strategy=shared or --strategy=per-user/);
        await expect(chooseStrategy(null, { interactive: false, ask: never })).rejects.toThrow(/Nothing was changed/);
    });

    it('in a terminal it asks, explaining both in one line each, and takes the answer', async () => {
        const questions: string[] = [];
        const ask = async (question: string) => { questions.push(question); return ' shared '; };
        expect(await chooseStrategy(null, { interactive: true, ask })).toBe('shared');
        expect(questions[0]).toContain(STRATEGY_HELP);
        await expect(chooseStrategy(null, { interactive: true, ask: async () => '' })).rejects.toThrow(/No strategy chosen/);
        await expect(chooseStrategy(null, { interactive: true, ask: async () => 'maybe' })).rejects.toThrow(/not valid/);
    });
});

describe('defineModule: ownedBy of a tenant entity', () => {
    const module = (tenantEntities: any[]) => defineModule({ name: 'orders_test', version: '1.0.0', description: 'test', tenantEntities });

    it('is optional and travels with the declaration (the registry lists it)', () => {
        const registry = new ModuleRegistry();
        registry.register(module([Order, { entity: Line, ownedBy: { parent: Order, column: 'order_id' } },
            { entity: Other, column: 'org_id', ownedBy: { userColumn: 'user_id', billingColumn: 'owner_id', onlyWhen: { column: 'kind', equals: 'a' } } }]));
        const [plain, byParent, byUser] = registry.tenantEntities();
        expect(plain).toEqual(expect.objectContaining({ entity: Order, column: 'tenant_id' }));
        expect(plain.ownedBy).toBeUndefined();
        expect(byParent.ownedBy).toEqual({ parent: Order, column: 'order_id' });
        expect(byUser).toEqual(expect.objectContaining({ column: 'org_id', ownedBy: expect.objectContaining({ userColumn: 'user_id', billingColumn: 'owner_id' }) }));
    });

    it('says it one way and with column names', () => {
        expect(() => module([{ entity: Order, ownedBy: {} }])).toThrow(/one way/);
        expect(() => module([{ entity: Order, ownedBy: { userColumn: 'user_id', parent: Line, column: 'x' } }])).toThrow(/one way/);
        expect(() => module([{ entity: Order, ownedBy: { parent: Line } }])).toThrow(/column that points to its parent/);
        expect(() => module([{ entity: Order, ownedBy: { userColumn: 'user id' } }])).toThrow(/column names/);
        expect(() => module([{ entity: Order, ownedBy: { userColumn: 'user_id', onlyWhen: { column: 'k', equals: 5 } } }])).toThrow(/onlyWhen/);
    });
});
