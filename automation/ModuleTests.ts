import fs from 'fs';
import path from 'path';

/*
    The tests of each module of the framework, in one place: the convention test checks that every module has them, `npm run test:modules`
    runs the ones of the modules that are on, and `npm run tenshi map` lists them next to each module.
*/

/**
 * The tests of each module: [a unit test, an integration or e2e test, a word both of them say when they test that module].
 * The key is the folder of the module in tenshi/builtin. A new module is added here, with its tests.
 */
export const MODULE_TESTS: Readonly<Record<string, readonly [string, string, RegExp]>> = Object.freeze({
    ai: ['unit/AIModule.test.ts', 'e2e/AI.e2e.test.ts', /ai/i],
    audit: ['unit/Rbac.test.ts', 'e2e/AuditPrivacy.e2e.test.ts', /audit/i],
    auth: ['unit/JWT.test.ts', 'e2e/AuthAndCrud.e2e.test.ts', /login|token/i],
    billing: ['unit/BillingBasics.test.ts', 'integration/Billing.test.ts', /plan|subscription/i],
    cache: ['unit/Cache.test.ts', 'integration/Cache.test.ts', /cache/i],
    config: ['unit/ConfigReload.test.ts', 'e2e/HotReload.e2e.test.ts', /config/i],
    customer_chat: ['unit/CustomerChat.test.ts', 'e2e/CustomerChat.e2e.test.ts', /customer/i],
    credits: ['unit/Credits.test.ts', 'integration/Credits.test.ts', /credit/i],
    document: ['unit/FileStorage.test.ts', 'e2e/ModulesReview.e2e.test.ts', /document|file/i],
    email: ['unit/EmailTransporters.test.ts', 'e2e/EmailProviders.e2e.test.ts', /email|mail/i],
    embeddings: ['unit/Embeddings.test.ts', 'e2e/Embeddings.e2e.test.ts', /embedding/i],
    health: ['unit/GracefulShutdown.test.ts', 'e2e/Shutdown.e2e.test.ts', /shutdown|ready|health/i],
    jobs: ['unit/QueueBasics.test.ts', 'integration/JobQueue.test.ts', /job|queue/i],
    leads: ['unit/Leads.test.ts', 'e2e/Leads.e2e.test.ts', /lead/i],
    log: ['unit/BarridoModules.test.ts', 'integration/UserAndLogs.test.ts', /log/i],
    mcp: ['unit/McpModuleParts.test.ts', 'e2e/Mcp.e2e.test.ts', /mcp/i],
    notification: ['unit/NotificationUtils.test.ts', 'e2e/ModulesReview.e2e.test.ts', /notification/i],
    openapi: ['unit/OpenApiBuilder.test.ts', 'e2e/OpenApi.e2e.test.ts', /openapi/i],
    organization: ['unit/Tenancy.test.ts', 'e2e/Organizations.e2e.test.ts', /organization/i],
    payments: ['unit/PaymentBasics.test.ts', 'e2e/Payments.e2e.test.ts', /payment/i],
    preferences: ['unit/FeaturesAndPreferences.test.ts', 'e2e/PlatformAdmin.e2e.test.ts', /preference/i],
    privacy: ['unit/Embeddings.test.ts', 'e2e/AuditPrivacy.e2e.test.ts', /privacy|erase|export/i],
    prompts: ['unit/PromptsParts.test.ts', 'e2e/Prompts.e2e.test.ts', /prompt/i],
    rag: ['unit/RagModule.test.ts', 'e2e/Rag.e2e.test.ts', /rag/i],
    reports: ['unit/Reports.test.ts', 'e2e/Reports.e2e.test.ts', /report|dashboard/i],
    role: ['unit/Rbac.test.ts', 'integration/RbacAndSessions.test.ts', /role/i],
    schedules: ['unit/Schedules.test.ts', 'e2e/Schedules.e2e.test.ts', /schedule/i],
    semantic: ['unit/SemanticMatcher.test.ts', 'e2e/Embeddings.e2e.test.ts', /semantic/i],
    udc: ['unit/Automation.test.ts', 'e2e/AuthAndCrud.e2e.test.ts', /udc|unit_dynamic/i],
    uploads: ['unit/UploadsHelpers.test.ts', 'e2e/Uploads.e2e.test.ts', /upload/i],
    user: ['unit/BarridoModules.test.ts', 'integration/UserAndLogs.test.ts', /user/i],
    webhooks: ['unit/WebhookBasics.test.ts', 'e2e/Webhooks.e2e.test.ts', /webhook/i],
});

/** The folder of tenshi/builtin that holds each module, by the name the module has in its defineModule ("queue" -> "jobs"). */
export function moduleFolders(root: string): Record<string, string> {
    const builtin = path.join(root, 'tenshi', 'builtin');
    const folders: Record<string, string> = {};
    for (const entry of fs.readdirSync(builtin, { withFileTypes: true }).filter(item => item.isDirectory())) {
        for (const file of fs.readdirSync(path.join(builtin, entry.name)).filter(name => /Module\.ts$/.test(name))) {
            const match = /defineModule\(\{\s*name:\s*["']([a-z_]+)["']/.exec(fs.readFileSync(path.join(builtin, entry.name, file), 'utf8'));
            if (match) folders[match[1]] = entry.name;
        }
    }
    return folders;
}

/** The test files (from the root, with "/") of the module [name]: empty for a module that is not of the framework. */
export function testsOfModule(name: string, folders: Record<string, string>): string[] {
    const tests = MODULE_TESTS[folders[name] ?? ''];
    return tests ? [`test/${tests[0]}`, `test/${tests[1]}`] : [];
}
