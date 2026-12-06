import { OAuthIdentityUserProvider1795478403600 } from '../../tenshi/migrations/oauth/1795478403600-OAuthIdentityUserProvider';

/*
    The migration that makes (user_id, provider) unique stops, and changes nothing, when a user already has two
    accounts of the same login provider. A query runner double records what it was asked.
*/
function runnerWith(options: { hasTable?: boolean; indexExists?: boolean; duplicates?: any[] }) {
    const queries: string[] = [];
    const runner: any = {
        connection: { options: { type: 'mariadb' } },
        hasTable: async () => options.hasTable ?? true,
        query: async (sql: string) => {
            queries.push(sql);
            if (sql.includes('information_schema.STATISTICS')) return [{ n: options.indexExists ? 1 : 0 }];
            if (sql.includes('GROUP BY user_id, provider')) return options.duplicates ?? [];
            return [];
        },
    };
    return { runner, queries };
}

describe('migration OAuthIdentityUserProvider: one login-provider account per user and provider', () => {
    const migration = new OAuthIdentityUserProvider1795478403600();

    it('stops with a message that lists the duplicates and never deletes nor creates anything', async () => {
        const { runner, queries } = runnerWith({ duplicates: [
            { user_id: '7', provider: 'google', total: 2, ids: '11,15' },
            { user_id: '9', provider: 'github', total: '3', ids: '12,13,14' },
        ] });
        const failure = await migration.up(runner).catch(error => error);
        expect(failure).toBeInstanceOf(Error);
        expect(failure.message).toContain('user_id=7 provider=google: 2 accounts (oauth_identities.id 11,15)');
        expect(failure.message).toContain('user_id=9 provider=github: 3 accounts (oauth_identities.id 12,13,14)');
        expect(failure.message).toContain('Nothing was changed');
        expect(queries.filter(sql => /^\s*(DELETE|UPDATE|ALTER|CREATE|DROP)/i.test(sql))).toEqual([]);
    });

    it('creates the unique index when there are no duplicates, and does nothing when it exists or the table is not there', async () => {
        const clean = runnerWith({});
        await migration.up(clean.runner);
        expect(clean.queries.some(sql => /CREATE UNIQUE INDEX `IDX_oauth_identities_user_provider` ON `oauth_identities` \(`user_id`, `provider`\)/.test(sql))).toBe(true);

        const existing = runnerWith({ indexExists: true });
        await migration.up(existing.runner);
        expect(existing.queries.some(sql => /^\s*(CREATE|ALTER|DELETE)/i.test(sql))).toBe(false);

        const noTable = runnerWith({ hasTable: false });
        await migration.up(noTable.runner);
        expect(noTable.queries).toEqual([]);
    });
});
