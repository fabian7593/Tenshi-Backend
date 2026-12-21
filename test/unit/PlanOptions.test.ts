import fs from 'fs';
import path from 'path';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { AI_PLAN_PIECES, planFeatureOf } from '@TenshiJS/ai/AIFeatures';
import { ADVANCED_FEATURE } from '@TenshiJS/ai/AITiers';
import { planOptionsOf } from '@TenshiJS/billing/PlanOptions';
import { defineModule, TenshiModuleDefinition } from '@TenshiJS/modules/defineModule';
import { SUPPORTED_LANGUAGES } from '@TenshiJS/i18n/Languages';
import { parsePlanBody } from '@TenshiJS/builtin/billing/validations/PlanValidations';
import { aiModule } from '@TenshiJS/builtin/ai/AIModule';
import { billingModule } from '@TenshiJS/builtin/billing/BillingModule';
import { creditsModule } from '@TenshiJS/builtin/credits/CreditsModule';
import { customerChatModule } from '@TenshiJS/builtin/customer_chat/CustomerChatModule';
import { organizationsModule } from '@TenshiJS/builtin/organization/OrganizationsModule';
import { ragModule } from '@TenshiJS/builtin/rag/RagModule';
import { uploadsModule } from '@TenshiJS/builtin/uploads/UploadsModule';
import { webhooksModule } from '@TenshiJS/builtin/webhooks/WebhooksModule';

/*
    The catalog of the editor of plans (GET /plan/options): whoever makes a plan chooses from a list with names, in their language,
    and never types a code by heart. Without a database.
*/

const TENSHI = [organizationsModule, webhooksModule, customerChatModule, uploadsModule, ragModule, aiModule, creditsModule, billingModule];
const none = { features: [], limits: {}, credits: {} };

const sample = (extra: Partial<TenshiModuleDefinition>) => defineModule({ name: 'matches', version: '1.0.0', description: 'x', ...extra });

describe('what a plan can include, by name', () => {
    it('every feature, limit and credit of Tenshi has a name and a line in the five languages', () => {
        for (const language of SUPPORTED_LANGUAGES) {
            const options = planOptionsOf(language, [none], TENSHI);
            for (const item of [...options.features, ...options.limits, ...options.credit_types].filter(entry => entry.declared)) {
                expect(item.name).not.toBe('');
                expect(item.description ?? '').not.toBe('');
                // A name is words, never the code itself
                expect(item.name).not.toMatch(/_|\./);
            }
            for (const group of options.groups) expect(group.name).not.toBe('');
        }
    });

    it('has everything the framework asks a plan for', () => {
        const options = planOptionsOf('en', [none], TENSHI);
        const codes = options.features.map(item => item.code);
        expect(codes).toEqual(expect.arrayContaining(['branding', 'white_label', 'custom_domain', 'webhooks', 'customer_chat', ADVANCED_FEATURE,
                                                      ...AI_PLAN_PIECES.map(planFeatureOf)]));
        expect(options.limits.map(item => item.metric)).toEqual(expect.arrayContaining(['members', 'client_workspaces', 'exports_per_month', 'uploads.max_file_mb',
                                                                                        'rag.documents', 'rag.storage_mb', 'ai_credits_pause_at_percent',
                                                                                        'customer_chat_conversations_per_month']));
        expect(options.credit_types.map(item => item.type)).toEqual(['ai']);
        // What a plan without the limit means: an agency needs it written, a file has the size of the configuration
        const limit = (metric: string) => options.limits.find(item => item.metric === metric);
        expect(limit('client_workspaces')).toMatchObject({ when_empty: 'none', period: 'lifetime' });
        expect(limit('exports_per_month')).toMatchObject({ when_empty: 'unlimited', period: 'month' });
        expect(limit('uploads.max_file_mb')).toMatchObject({ when_empty: 'default', default_value: ConfigManager.getInstance().getConfig().UPLOADS.DEFAULT_MAX_FILE_MB });
        expect(limit('ai_credits_pause_at_percent')).toMatchObject({ max: 100 });
    });

    it('a module that is off adds nothing', () => {
        const options = planOptionsOf('en', [none], [billingModule]);
        expect(options.features.filter(item => item.declared)).toEqual([]);
        expect(options.limits.map(item => item.metric)).toEqual(['exports_per_month']);
    });

    it('an application declares its own, with its words in each language and its own heading', () => {
        const matches = sample({
            planFeatures: [{ code: 'priority_matching', texts: { en: { name: 'Priority matching', description: 'First in the line.' }, es: { name: 'Prioridad en las partidas' } } }],
            planLimits: [{ metric: 'matches_per_week', group: 'matches', texts: { en: { name: 'Matches' } } }],
            creditTypes: [{ type: 'sms', texts: { en: { name: 'Text messages' } } }],
        });
        const spanish = planOptionsOf('es', [none], [matches]);
        expect(spanish.features.find(item => item.code === 'priority_matching')).toMatchObject({ name: 'Prioridad en las partidas', description: null, group: 'app', declared: true });
        expect(spanish.limits[0]).toMatchObject({ metric: 'matches_per_week', period: 'week', group: 'matches' });
        expect(spanish.groups).toEqual(expect.arrayContaining([{ key: 'matches', name: 'Matches' }, { key: 'app', name: 'De tu app' }]));
        // A language nobody wrote reads English
        expect(planOptionsOf('ja', [none], [matches]).credit_types[0]).toMatchObject({ type: 'sms', name: 'Text messages' });
    });

    it('what a plan already has and nobody declares is kept, apart and readable', () => {
        const old = { features: ['old_reports', 'branding'], limits: { sessions_per_day: 3 }, credits: { sms: 10 } };
        const options = planOptionsOf('en', [old], [organizationsModule]);
        expect(options.features.find(item => item.code === 'old_reports')).toMatchObject({ name: 'Old reports', declared: false, group: 'app' });
        expect(options.features.filter(item => item.code === 'branding')).toHaveLength(1);
        expect(options.limits.find(item => item.metric === 'sessions_per_day')).toMatchObject({ name: 'Sessions', period: 'day', declared: false });
        expect(options.credit_types).toEqual([expect.objectContaining({ type: 'sms', declared: false })]);
    });

    it('a mistake in the declaration stops the start and says where', () => {
        expect(() => sample({ planFeatures: [{ code: 'with spaces' }] })).toThrow(/planFeatures "with spaces"/);
        expect(() => sample({ planFeatures: [{ code: 'one' }, { code: 'one' }] })).toThrow(/declared twice/);
        expect(() => sample({ planLimits: [{ metric: 'size', whenEmpty: 'default' }] })).toThrow(/needs defaultValue/);
        expect(() => sample({ creditTypes: [{ type: 'sms', texts: { es: { name: 'Mensajes' } } as any }] })).toThrow(/need English/);
    });
});

describe('the limits of a plan in another shape', () => {
    it('the list GET /plan/get answers is refused saying which shape the edit wants', () => {
        const list = [{ metric: 'members', limit: 5, period: 'lifetime' }];
        expect(() => parsePlanBody({ limits: list }, false)).toThrow(/an object of name and number, such as \{ "members": 5.*not the list/);
        expect(parsePlanBody({ limits: { members: 5 } }, false).limits).toEqual({ members: 5 });
    });
});

/*
    A plan feature the code asks for and nobody declares would be one more code somebody has to know by heart: every constant that
    names one is in the catalog. The check reads the code, so a new one without its declaration fails here.
*/
describe('nothing the framework asks a plan for is left out', () => {
    const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
        entry.isDirectory() ? files(path.join(dir, entry.name)) : entry.name.endsWith('.ts') ? [path.join(dir, entry.name)] : []);

    it('every "features.includes" and "limits[...]" of tenshi/ with a name written in the code is declared', () => {
        const options = planOptionsOf('en', [none], TENSHI);
        const known = new Set([...options.features.map(item => item.code), ...options.limits.map(item => item.metric)]);
        const asked = new Set<string>();
        for (const file of files(path.resolve('tenshi'))) {
            const code = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
            for (const [, name] of code.matchAll(/(?:features(?:\?)?\.includes\(|planHasFeature\([^,()]+, )["']([a-z_]+)["']/g)) asked.add(name);
            for (const [, name] of code.matchAll(/(?:_METRIC|_FEATURE) = ["']([A-Za-z_.]+)["']/g)) asked.add(name);
        }
        expect(asked.size).toBeGreaterThan(3);
        expect([...asked].filter(name => !known.has(name))).toEqual([]);
    });
});
