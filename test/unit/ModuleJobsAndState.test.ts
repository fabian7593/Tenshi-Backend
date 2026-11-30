import express from 'express';
import request from 'supertest';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { defineModule } from '@TenshiJS/modules/defineModule';
import { isModuleEnabled, ModuleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { installedModulesOf, readInstalledModules, tablesOf } from '@TenshiJS/modules/ModuleStateRepository';
import { RENAMED_MIGRATIONS } from '@TenshiJS/persistance/MigrationRunner';
import { setShuttingDown } from '@TenshiJS/utils/ShutdownState';
import { Payment } from '@TenshiJS/entity/Payment';
import HealthRoutes from '@TenshiJS/builtin/health/routers/HealthRoutes';
import { APP_MODULES } from '@index/appModules';

/*
    The modules without a database: the scheduled jobs of the built-in modules call their
    maintenance work, which modules a database has installed (read from its recorded migrations),
    the event bus a module sees, the readiness route while the process closes, and the public entry
    points (tenshi/ai, tenshi/oauth, tenshi/queue) that the applications import.
*/

// The repository of the login tickets connects to the database when it is built: a fake one here
jest.mock('@TenshiJS/security/AuthTicketRepository', () => {
    const purgeExpired = jest.fn(async () => 0);
    return { AuthTicketRepository: jest.fn(() => ({ purgeExpired })), purgeExpired };
});

const config = ConfigManager.getInstance().getConfig();

function jobOf(name: string) {
    const job = APP_MODULES.flatMap(module => module.jobs ?? []).find(item => item.name === name);
    if (!job) throw new Error(`No job ${name}`);
    return job;
}

describe('the scheduled jobs of the built-in modules', () => {
    // The maintenance functions are replaced: the jobs must call them, the work itself has its own tests
    const nodeCache = require('@TenshiJS/utils/nodeCacheUtils');
    const auditRetention = require('@TenshiJS/audit/AuditRetention');
    const jobRetention = require('@TenshiJS/queue/JobRetention');
    const payments = require('@TenshiJS/payments');
    const webhooks = require('@TenshiJS/webhooks');
    const tickets = require('@TenshiJS/security/AuthTicketRepository');
    const store = config.JWT.REVOCATION_STORE;

    afterEach(() => {
        jest.restoreAllMocks();
        config.JWT.REVOCATION_STORE = store;
    });

    it('every job of the list has a handler that does its work', async () => {
        const calls: string[] = [];
        jest.spyOn(nodeCache, 'purgeExpiredRevocations').mockImplementation(async () => { calls.push('revocations'); return 0; });
        tickets.purgeExpired.mockImplementation(async () => { calls.push('tickets'); return 0; });
        jest.spyOn(auditRetention, 'purgeOldAuditLogs').mockImplementation(async () => { calls.push('audit'); return 0; });
        jest.spyOn(jobRetention, 'purgeOldJobs').mockImplementation(async () => { calls.push('jobs'); return 0; });
        jest.spyOn(payments, 'runSubscriptionMaintenance').mockImplementation(async () => { calls.push('subscriptions'); return {}; });
        jest.spyOn(payments, 'runPaymentReconciliation').mockImplementation(async () => { calls.push('reconcile'); });
        jest.spyOn(webhooks, 'purgeOldWebhookDeliveries').mockImplementation(async () => { calls.push('deliveries'); return 0; });

        config.JWT.REVOCATION_STORE = 'database';
        for (const name of ['tenshi:purge-revoked-tokens', 'tenshi:purge-auth-tickets', 'tenshi:purge-audit-logs', 'tenshi:purge-jobs',
                            'tenshi:subscriptions', 'tenshi:payments-reconcile', 'tenshi:purge-webhook-deliveries']) {
            await jobOf(name).handler();
        }
        expect(calls).toEqual(['revocations', 'tickets', 'audit', 'jobs', 'subscriptions', 'reconcile', 'deliveries']);
    });

    it('the revoked tokens kept in memory are not purged from the database', async () => {
        const purge = jest.spyOn(nodeCache, 'purgeExpiredRevocations').mockResolvedValue(0);
        config.JWT.REVOCATION_STORE = 'memory';
        await jobOf('tenshi:purge-revoked-tokens').handler();
        expect(purge).not.toHaveBeenCalled();
    });

    it('every job name is unique (the scheduler runs each one once per cron)', () => {
        const names = APP_MODULES.flatMap(module => (module.jobs ?? []).map(job => job.name));
        expect(new Set(names).size).toBe(names.length);
    });
});

describe('which modules a database has installed (read before the connection of the start)', () => {
    const registry = new ModuleRegistry();
    registry.register(...APP_MODULES, defineModule({ name: 'plain', version: '1.0.0', description: 'a module without tables' }));

    it('a module is installed when one of its migrations is recorded', () => {
        const installed = installedModulesOf(registry, new Set(['Payments1795478400820']), new Set());
        expect(installed.has('payments')).toBe(true);
        expect(installed.has('billing')).toBe(false);
    });

    it('the combined migrations of before 2.0 install every module they created', () => {
        const installed = installedModulesOf(registry, new Set(Object.keys(RENAMED_MIGRATIONS)), new Set());
        expect([...installed]).toEqual(expect.arrayContaining(['document', 'notification', 'udc', 'queue', 'webhooks', 'preferences', 'billing', 'payments']));
        expect(installed.has('ai')).toBe(false);
    });

    it('a module without migrations follows its row of tenshi_modules; a row alone never installs a module with migrations', () => {
        const installed = installedModulesOf(registry, new Set(), new Set(['plain', 'payments']));
        expect(installed.has('plain')).toBe(true);
        expect(installed.has('payments')).toBe(false);
    });

    it('other engines than MySQL / MariaDB follow MODULES only (nothing is read)', async () => {
        const postgres = { ...config, DB: { ...config.DB, TYPE: 'postgres' } } as any;
        expect((await readInstalledModules(postgres, registry)).size).toBe(0);
    });

    it('the tables of a module that this connection did not load come from their @Entity decorator', () => {
        class NotAnEntity {}
        const dataSource = { getMetadata: () => { throw new Error('not loaded'); } } as any;
        const definition = defineModule({ name: 'unloaded', version: '1.0.0', description: 'not loaded', entities: [Payment, NotAnEntity], tables: ['extra_table'] });
        expect(tablesOf(dataSource, definition).sort()).toEqual(['extra_table', 'payments']);
    });
});

describe('the registry of the application', () => {
    it('refuses what was not made with defineModule()', () => {
        expect(() => new ModuleRegistry().register(null as any)).toThrow(/defineModule/);
        expect(() => new ModuleRegistry().register({ version: '1.0.0' } as any)).toThrow(/defineModule/);
    });

    it('isModuleEnabled reads MODULES of the configuration in use (core modules: always)', () => {
        const before = config.MODULES.payments;
        try {
            config.MODULES.payments = true;
            expect(isModuleEnabled('payments')).toBe(true);
            config.MODULES.payments = false;
            expect(isModuleEnabled('payments')).toBe(false);
            expect(isModuleEnabled('auth')).toBe(true);
        } finally {
            config.MODULES.payments = before;
        }
    });

    it('the durable subscribers of a module are only queued while it is on', () => {
        const registry = new ModuleRegistry();
        registry.register(defineModule({ name: 'unit-durable', version: '1.0.0', description: 'durable subscriber' }));
        const bus = { on: jest.fn(), onDurable: jest.fn(), off: jest.fn() };
        const handler = async () => undefined;
        registry.busFor('unit-durable', bus as any).onDurable('user.registered' as any, handler, { name: 'unit:durable' });
        const options = bus.onDurable.mock.calls[0][2];
        expect(bus.onDurable).toHaveBeenCalledWith('user.registered', handler, expect.objectContaining({ name: 'unit:durable' }));
        try {
            config.MODULES['unit-durable'] = true;
            expect(options.isActive()).toBe(true);
            config.MODULES['unit-durable'] = false;
            expect(options.isActive()).toBe(false);
        } finally {
            delete config.MODULES['unit-durable'];
        }
    });
});

describe('the readiness route while the process closes', () => {
    afterEach(() => setShuttingDown(false));

    it('GET /ready answers 503 without asking the database, GET /health still 200', async () => {
        const app = express();
        app.use(new HealthRoutes().getRouter());
        setShuttingDown(true);
        const ready = await request(app).get('/ready');
        expect(ready.status).toBe(503);
        expect(ready.body).toEqual({ status: 'shutting_down', checks: { database: 'skipped' } });
        expect((await request(app).get('/health')).status).toBe(200);
    });
});

describe('the public entry points of the core', () => {
    it('tenshi/ai exports the client, the providers, RAG and the agents', () => {
        const ai = require('@TenshiJS/ai');
        // MemoryRagStore went away (the RAG works on its tables, module rag)
        for (const name of ['AIClient', 'AIProviderFactory', 'getAIClient', 'FakeProvider', 'FallbackProvider', 'RagService',
                            'ragService', 'reciprocalRankFusion', 'Orchestrator', 'Verifiers', 'runAgent', 'chunkText', 'AI_ENTITIES']) {
            expect(ai[name]).toBeDefined();
        }
    });

    it('tenshi/oauth exports the factory, the providers and the PKCE helpers', () => {
        const oauth = require('@TenshiJS/oauth');
        for (const name of ['OAuthProviderFactory', 'resolveOAuthProvider', 'OAuthError', 'createPkcePair', 'JwksCache',
                            'verifyIdToken', 'OidcProvider', 'GoogleProvider', 'LinkedInProvider', 'GitHubProvider']) {
            expect(oauth[name]).toBeDefined();
        }
    });

    it('tenshi/queue exports the queue, the worker and the retention', () => {
        const queue = require('@TenshiJS/queue');
        for (const name of ['JobQueue', 'jobQueue', 'JobWorker', 'startQueueWorker', 'stopQueueWorker', 'JobRepository',
                            'PermanentJobError', 'backoffDelayMs', 'purgeOldJobs']) {
            expect(queue[name]).toBeDefined();
        }
    });
});
