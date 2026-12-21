import ConfigManager, { DEFAULT_WEBHOOK_EVENTS } from '@TenshiJS/config/ConfigManager';
import { SUPPORTED_LANGUAGES } from '@TenshiJS/i18n/Languages';
import { hasText, translate } from '@TenshiJS/i18n/Texts';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { loadAppModules } from '@TenshiJS/app/Composition';
import { eventBus } from '@TenshiJS/events/EventBus';
import { WebhookEndpoint } from '@TenshiJS/entity/WebhookEndpoint';
import { WebhookDelivery } from '@TenshiJS/entity/WebhookDelivery';
import { declareWebhookEvent, declareWebhookGroup, resetWebhookCatalogForTests, webhookCatalog, webhookEventDefinition } from '@TenshiJS/webhooks/WebhookCatalog';
import { WebhookDeliveryJob, endpointSecretContextOf } from '@TenshiJS/webhooks/WebhookDeliveryJob';
import { SecretBox } from '@TenshiJS/security/SecretBox';
import { deliveryReasonOf, endpointStateOf } from '@TenshiJS/builtin/webhooks/dtos/WebhookDTO';
import { moveWebhookDestinations } from '@TenshiJS/builtin/webhooks/services/WebhookTenancy';

/*
    Phase 4 of the webhooks without a database: the catalog (every event of Tenshi has a group, texts in every language and an example
    with what a company needs), what the screens show of a destination and of a delivery, and a destination that keeps failing pauses
    by itself once.
*/

const config = ConfigManager.getInstance().getConfig();
const modulesBackup = { ...config.MODULES };
const webhooksBackup = JSON.parse(JSON.stringify(config.WEBHOOKS));

beforeAll(() => {
    loadAppModules();
    Object.assign(config.MODULES, { payments: true, billing: true, uploads: true, ai: true, schedules: true });
});

afterAll(() => {
    Object.assign(config.MODULES, modulesBackup);
    Object.assign(config.WEBHOOKS, webhooksBackup);
    setTenancyModeForTests(null);
    resetWebhookCatalogForTests();
});

describe('the catalog of the events', () => {
    it('every event Tenshi offers has a group, a title and a description in every language, and an example', () => {
        for (const name of DEFAULT_WEBHOOK_EVENTS) {
            const definition = webhookEventDefinition(name);
            expect([name, definition?.group]).toEqual([name, expect.any(String)]);
            expect([name, hasText('webhooks', `event.${name}.title`), hasText('webhooks', `event.${name}.description`)]).toEqual([name, true, true]);
            for (const language of SUPPORTED_LANGUAGES) {
                expect(translate(language, 'webhooks', `event.${name}.title`)).not.toBe('');
            }
            expect(Object.keys(definition!.example).length).toBeGreaterThan(0);
            // Ids and small facts only: never a secret or a whole record
            expect(JSON.stringify(definition!.example)).not.toMatch(/secret|password|token|email/i);
        }
        expect(new Set(DEFAULT_WEBHOOK_EVENTS.map(name => webhookEventDefinition(name)!.group)).size).toBeGreaterThan(4);
    });

    it('the notice of a paused destination speaks for the app, never with the name of the framework', () => {
        for (const language of SUPPORTED_LANGUAGES) {
            const text = translate(language, 'webhooks', 'notice.paused.message', { count: 2, destination: 'Sales sheet' });
            expect([language, text]).toEqual([language, expect.not.stringContaining('Tenshi')]);
            expect(text).toContain('Sales sheet');
        }
    });

    it('the events of a company say which company (organizationId): its destinations receive them only then', () => {
        for (const name of DEFAULT_WEBHOOK_EVENTS) {
            expect([name, webhookEventDefinition(name)!.example]).toEqual([name, expect.objectContaining({ organizationId: expect.any(String) })]);
        }
    });

    it('answers in the language of the person, with every language for the screens, in the order of the groups', () => {
        setTenancyModeForTests('multi');
        const english = webhookCatalog(DEFAULT_WEBHOOK_EVENTS, 'en');
        const spanish = webhookCatalog(DEFAULT_WEBHOOK_EVENTS, 'es');
        const joined = english.events.find(event => event.name === 'organization.member_added')!;
        expect(joined).toEqual(expect.objectContaining({ group: 'team', version: 1, title: 'Someone joined the team' }));
        expect(joined.example).toEqual({ id: expect.stringMatching(/^evt_/), type: 'organization.member_added', created_at: expect.any(String), data: expect.any(Object) });
        expect(spanish.events.find(event => event.name === 'organization.member_added')!.title).toBe('Alguien entró al equipo');
        expect(english.groups[0]).toEqual(expect.objectContaining({ key: 'payments', name: 'Payments' }));
        expect(spanish.groups.find(group => group.key === 'team')!.name).toBe('Equipo');
        expect(english.events[0].group).toBe('payments');
    });

    it('without companies, or with its module off, an event is not offered', () => {
        setTenancyModeForTests('single');
        const names = webhookCatalog(DEFAULT_WEBHOOK_EVENTS, 'en').events.map(event => event.name);
        expect(names).toContain('payment.succeeded');
        expect(names).not.toContain('organization.member_added');
        expect(names).not.toContain('customer_chat.message_left');
        config.MODULES.uploads = false;
        expect(webhookCatalog(DEFAULT_WEBHOOK_EVENTS, 'en').events.map(event => event.name)).not.toContain('import.finished');
        config.MODULES.uploads = true;
    });

    it('an application declares its own events and groups; one nobody described goes to "other"', () => {
        declareWebhookGroup('reservations', { en: 'Reservations', es: 'Reservas' });
        declareWebhookEvent({
            name: 'reservation.created', group: 'reservations', version: 2,
            texts: { en: { title: 'A reservation was made', description: 'Someone booked a table.' }, es: { title: 'Se hizo una reserva', description: 'Alguien reservó una mesa.' } },
            example: { reservationId: 81, organizationId: 'org', people: 4 },
        });
        const catalog = webhookCatalog(['payment.succeeded', 'reservation.created', 'thing.happened'], 'es');
        expect(catalog.events.map(event => [event.name, event.group])).toEqual([['payment.succeeded', 'payments'], ['reservation.created', 'reservations'], ['thing.happened', 'other']]);
        expect(catalog.events[1]).toEqual(expect.objectContaining({ title: 'Se hizo una reserva', version: 2 }));
        // A language the application did not write reads the English text
        expect(webhookCatalog(['reservation.created'], 'ja').events[0].title).toBe('A reservation was made');
        expect(catalog.events[2]).toEqual(expect.objectContaining({ title: 'thing.happened', description: '' }));
        expect(() => declareWebhookEvent({ name: 'Bad Name', group: 'x', example: {} })).toThrow(/reservation.created/);
        expect(() => declareWebhookEvent({ name: 'a.b', group: '', example: {} })).toThrow(/group/);
    });
});

describe('what the screens show', () => {
    it('a delivery run again for a paused destination reads canceled on the screen of the tasks, not done', async () => {
        const { deliveryOutcome } = await import('@TenshiJS/webhooks/index');
        const repository = (status: string) => ({ findDelivery: async () => ({ status }) as any });
        await expect(deliveryOutcome({ status: 'succeeded' } as any, { deliveryId: 9 }, repository('canceled'))).resolves.toEqual({ state: 'canceled' });
        await expect(deliveryOutcome({ status: 'succeeded' } as any, { deliveryId: 9 }, repository('succeeded'))).resolves.toEqual({});
        await expect(deliveryOutcome({ status: 'dead' } as any, { deliveryId: 9 }, repository('canceled'))).resolves.toEqual({});
        await expect(deliveryOutcome({ status: 'succeeded' } as any, null, repository('canceled'))).resolves.toEqual({});
    });

    it('the state of a destination', () => {
        expect(endpointStateOf({ is_active: true, off_reason: null, failing_since: null })).toBe('working');
        expect(endpointStateOf({ is_active: true, off_reason: null, failing_since: new Date() })).toBe('failing');
        expect(endpointStateOf({ is_active: false, off_reason: null, failing_since: null })).toBe('paused');
        expect(endpointStateOf({ is_active: false, off_reason: 'failures', failing_since: new Date() })).toBe('paused_by_itself');
    });

    it('why a delivery did not arrive, as a code the screen says in words', () => {
        const of = (status: WebhookDelivery['status'], response_code: number | null, last_error: string | null) => deliveryReasonOf({ status, response_code, last_error });
        expect(of('succeeded', 200, null)).toBeNull();
        expect(of('pending', null, null)).toBeNull();
        expect(of('failed', 500, 'answered 500')).toBe('answered_error');
        expect(of('failed', null, 'Blocked: x resolves to a private or local address (SSRF protection)')).toBe('blocked');
        expect(of('retrying', null, 'no answer in 10000 ms (WEBHOOKS.TIMEOUT_MS)')).toBe('timeout');
        expect(of('failed', null, 'getaddrinfo ENOTFOUND nowhere.example')).toBe('not_found');
        expect(of('failed', null, 'connect ECONNREFUSED 127.0.0.1:9')).toBe('refused');
        expect(of('failed', null, 'socket hang up')).toBe('unreachable');
        expect(of('canceled', null, 'the endpoint was deleted or paused')).toBe('canceled');
    });
});

describe('a destination that keeps failing pauses by itself', () => {
    const KEY = 'unit-test-key-0123456789abcdef0123456789abcdef';

    function world(endpoint: WebhookEndpoint) {
        const state = { failures: 0, failingSince: null as Date | null, paused: false };
        const endpoints: any = {
            findEndpoint: async () => endpoint,
            markFailing: async (_id: number, since: Date) => { state.failingSince = state.failingSince ?? since; },
            addFailure: async (_id: number, since: Date) => { state.failingSince = state.failingSince ?? since; return ++state.failures; },
            markWorking: async () => { state.failures = 0; state.failingSince = null; },
            pauseForFailures: async () => { if (state.paused) return false; state.paused = true; return true; },
        };
        const deliveries: any = {
            findDelivery: async (id: number) => Object.assign(new WebhookDelivery(), { id, endpoint_id: endpoint.id, event: id >= 100 ? 'webhook.ping' : 'payment.failed',
                                                                                         event_id: `evt_${id}`, payload: '{}' }),
            recordAttempt: async () => undefined,
            setStatus: async () => undefined,
        };
        return { state, endpoints, deliveries };
    }

    it('counts only deliveries that ended failed; at the limit it pauses once and tells it; a test never counts', async () => {
        Object.assign(config.WEBHOOKS, { ENCRYPTION_KEY: KEY, PAUSE_AFTER_FAILURES: 2, BLOCK_PRIVATE_NETWORKS: false });
        const endpoint = Object.assign(new WebhookEndpoint(), { id: 9, user_id: 'u1', organization_id: 'org-a', url: 'https://example.com/hook', is_active: true });
        endpoint.secret_encrypted = new SecretBox(KEY).encrypt(Buffer.from('whsec_x', 'utf8'), endpointSecretContextOf(endpoint));
        const { state, endpoints, deliveries } = world(endpoint);
        const published = jest.spyOn(eventBus, 'publish').mockImplementation(async () => undefined as any);
        const job = new WebhookDeliveryJob(endpoints, deliveries, async () => ({ ok: false, status: 500, durationMs: 5, body: 'no', error: 'answered 500' }));
        const attempt = (id: number, isLastAttempt: boolean) =>
            job.run({ deliveryId: id }, { jobId: 1, type: 'webhook.deliver', queue: 'webhooks', attempt: 1, maxAttempts: 3, isLastAttempt }).catch(() => undefined);

        await attempt(1, false);
        expect(state).toEqual({ failures: 0, failingSince: expect.any(Date), paused: false });
        await attempt(1, true);
        expect(state.failures).toBe(1);
        // A test that fails does not count
        await attempt(100, true);
        expect(state.failures).toBe(1);
        // ...and its job ends well: the person reads the result, and the platform has nothing to run again
        await expect(job.run({ deliveryId: 101 }, { jobId: 2, type: 'webhook.deliver', queue: 'webhooks', attempt: 1, maxAttempts: 1, isLastAttempt: true })).resolves.toBeUndefined();
        await expect(job.run({ deliveryId: 4 }, { jobId: 3, type: 'webhook.deliver', queue: 'webhooks', attempt: 1, maxAttempts: 3, isLastAttempt: false })).rejects.toThrow('answered 500');
        await attempt(2, true);
        expect(state).toEqual(expect.objectContaining({ failures: 2, paused: true }));
        expect(published).toHaveBeenCalledWith('webhook.endpoint_paused', expect.objectContaining({ endpointId: 9, organizationId: 'org-a', userId: 'u1', failures: 2 }));
        await attempt(3, true);
        expect(published.mock.calls.filter(call => call[0] === 'webhook.endpoint_paused')).toHaveLength(1);
        published.mockRestore();
    });

    it('0 = never pauses; a delivery that arrives clears the failures', async () => {
        Object.assign(config.WEBHOOKS, { ENCRYPTION_KEY: KEY, PAUSE_AFTER_FAILURES: 0, BLOCK_PRIVATE_NETWORKS: false });
        const endpoint = Object.assign(new WebhookEndpoint(), { id: 10, user_id: 'u1', organization_id: null, url: 'https://example.com/hook', is_active: true });
        endpoint.secret_encrypted = new SecretBox(KEY).encrypt(Buffer.from('whsec_x', 'utf8'), endpointSecretContextOf(endpoint));
        const { state, endpoints, deliveries } = world(endpoint);
        let ok = false;
        const job = new WebhookDeliveryJob(endpoints, deliveries, async () => ok
            ? { ok: true, status: 200, durationMs: 5, body: 'ok', error: null }
            : { ok: false, status: 500, durationMs: 5, body: 'no', error: 'answered 500' });
        const context = { jobId: 1, type: 'webhook.deliver', queue: 'webhooks', attempt: 1, maxAttempts: 1, isLastAttempt: true };
        for (let i = 0; i < 5; i++) await job.run({ deliveryId: i + 1 }, context).catch(() => undefined);
        expect(state).toEqual(expect.objectContaining({ failures: 5, paused: false }));
        ok = true;
        await job.run({ deliveryId: 6 }, context);
        expect(state).toEqual({ failures: 0, failingSince: null, paused: false });
    });

    it('an address of the private network that was saved before is never called', async () => {
        Object.assign(config.WEBHOOKS, { ENCRYPTION_KEY: KEY, PAUSE_AFTER_FAILURES: 0, BLOCK_PRIVATE_NETWORKS: true, ALLOWED_HOSTS: [] });
        const endpoint = Object.assign(new WebhookEndpoint(), { id: 11, user_id: 'u1', organization_id: null, url: 'http://169.254.169.254/latest', is_active: true });
        endpoint.secret_encrypted = new SecretBox(KEY).encrypt(Buffer.from('whsec_x', 'utf8'), endpointSecretContextOf(endpoint));
        const { endpoints, deliveries } = world(endpoint);
        const send = jest.fn(async () => ({ ok: true, status: 200, durationMs: 5, body: 'ok', error: null }));
        const attempts: any[] = [];
        deliveries.recordAttempt = async (_id: number, attempt: any) => { attempts.push(attempt); };
        const job = new WebhookDeliveryJob(endpoints, deliveries, send);
        await expect(job.run({ deliveryId: 1 }, { jobId: 1, type: 'webhook.deliver', queue: 'webhooks', attempt: 1, maxAttempts: 1, isLastAttempt: true })).rejects.toThrow('private or local address');
        expect(send).not.toHaveBeenCalled();
        expect(attempts[0].error).toMatch(/^Blocked/);
    });

    it('the secret of a destination of a company is bound to the company, the one of a person to the person', () => {
        expect(endpointSecretContextOf({ user_id: 'u1', organization_id: 'org-a' })).toBe('webhook_endpoint:org:org-a');
        expect(endpointSecretContextOf({ user_id: 'u1', organization_id: null })).toBe('webhook_endpoint:u1');
    });
});

describe('the webhooks when the data moves to multi-tenant mode', () => {
    /** Records the statements; the table exists and the update changes [changed] rows. */
    function recorder(changed: number, tableExists = true) {
        const statements: Array<{ sql: string; params: unknown[] }> = [];
        const query = async (sql: string, params: unknown[] = []): Promise<any> => {
            statements.push({ sql, params });
            if (sql.includes('information_schema')) return [{ n: tableExists ? 1 : 0 }];
            return { affectedRows: changed };
        };
        return { statements, query };
    }

    it('gives the destinations of the super admin back to the platform (the strategy "shared" filled them with the default company)', async () => {
        const db = recorder(2);
        expect(await moveWebhookDestinations({ to: 'multi', query: db.query }, 'super_admin')).toBe(2);
        const update = db.statements.find(statement => statement.sql.startsWith('UPDATE'))!;
        expect(update.sql).toContain('SET e.organization_id = NULL');
        expect(update.sql).toContain('u.role_code = ?');
        expect(update.params).toEqual(['super_admin']);
    });

    it('does nothing going to single, without a super admin role, or without the table', async () => {
        const toSingle = recorder(5);
        expect(await moveWebhookDestinations({ to: 'single', query: toSingle.query }, 'super_admin')).toBe(0);
        expect(toSingle.statements).toEqual([]);
        const noRole = recorder(5);
        expect(await moveWebhookDestinations({ to: 'multi', query: noRole.query }, null)).toBe(0);
        expect(noRole.statements).toEqual([]);
        const noTable = recorder(5, false);
        expect(await moveWebhookDestinations({ to: 'multi', query: noTable.query }, 'super_admin')).toBe(0);
        expect(noTable.statements.some(statement => statement.sql.startsWith('UPDATE'))).toBe(false);
    });
});
