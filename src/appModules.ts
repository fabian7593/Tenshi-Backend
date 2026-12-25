//*************************************** */
//    The modules of the application
//*************************************** */
// Every feature is a module made with defineModule (tenshi/modules/defineModule.ts): its routes,
// entities, migrations, jobs, queue handlers, subscribers, privacy handlers, permissions and UDC
// types. MODULES of tenshi-config.json turns each one on or off; the core ones are always on.
//
// Add the modules of your application at the end of APP_MODULES (a module goes after the ones it
// depends on). The app (src/app.ts), the CLI (src/cli) and the tests read this one list.
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { TenshiModuleDefinition } from '@TenshiJS/modules/defineModule';

// Core: always on
import { configModule } from '@TenshiJS/builtin/config/ConfigModule';
import { healthModule } from '@TenshiJS/builtin/health/HealthModule';
import { authModule } from '@TenshiJS/builtin/auth/AuthModule';
import { usersModule } from '@TenshiJS/builtin/user/UsersModule';
import { rolesModule } from '@TenshiJS/builtin/role/RolesModule';
import { logsModule } from '@TenshiJS/builtin/log/LogsModule';
import { auditModule } from '@TenshiJS/builtin/audit/AuditModule';
import { privacyModule } from '@TenshiJS/builtin/privacy/PrivacyModule';
// Core, but it only works with TENANCY.MODE = "multi" (its tables exist in both modes)
import { organizationsModule } from '@TenshiJS/builtin/organization/OrganizationsModule';

// Optional modules of the framework
import { oauthModule } from '@TenshiJS/builtin/auth/OAuthModule';
import { preferencesModule } from '@TenshiJS/builtin/preferences/PreferencesModule';
import { queueModule } from '@TenshiJS/builtin/jobs/QueueModule';
import { webhooksModule } from '@TenshiJS/builtin/webhooks/WebhooksModule';
import { billingModule } from '@TenshiJS/builtin/billing/BillingModule';
import { paymentsModule } from '@TenshiJS/builtin/payments/PaymentsModule';
import { creditsModule } from '@TenshiJS/builtin/credits/CreditsModule';
import { promptsModule } from '@TenshiJS/builtin/prompts/PromptsModule';
import { aiModule } from '@TenshiJS/builtin/ai/AIModule';
import { vectorModule } from '@TenshiJS/builtin/ai/VectorModule';
import { embeddingsModule } from '@TenshiJS/builtin/embeddings/EmbeddingsModule';
import { ragModule } from '@TenshiJS/builtin/rag/RagModule';
import { cacheModule } from '@TenshiJS/builtin/cache/CacheModule';
import { reportsModule } from '@TenshiJS/builtin/reports/ReportsModule';
import { schedulesModule } from '@TenshiJS/builtin/schedules/SchedulesModule';
import { uploadsModule } from '@TenshiJS/builtin/uploads/UploadsModule';
import { openapiModule } from '@TenshiJS/builtin/openapi/OpenApiModule';
import { mcpModule } from '@TenshiJS/builtin/mcp/McpModule';
import { customerChatModule } from '@TenshiJS/builtin/customer_chat/CustomerChatModule';
import { leadsModule } from '@TenshiJS/builtin/leads/LeadsModule';

// Sample modules
import { udcModule } from '@TenshiJS/builtin/udc/UdcModule';
import { notificationModule } from '@TenshiJS/builtin/notification/NotificationModule';
import { documentModule } from '@TenshiJS/builtin/document/DocumentModule';
import { emailModule } from '@TenshiJS/builtin/email/EmailModule';
import { semanticModule } from '@TenshiJS/builtin/semantic/SemanticModule';

// Modules made by the generator (npm run tenshi generate module <Name>) are added below, one line each
// tenshi:generated-imports

/** The modules of this application, in the order their routes are mounted. */
export const APP_MODULES: ReadonlyArray<Readonly<TenshiModuleDefinition>> = Object.freeze([
    configModule, healthModule, authModule, oauthModule, usersModule, rolesModule, organizationsModule,
    udcModule, notificationModule, logsModule, emailModule, documentModule, auditModule, privacyModule, cacheModule,
    queueModule, webhooksModule, preferencesModule, billingModule, paymentsModule, creditsModule,
    vectorModule, embeddingsModule, semanticModule, promptsModule, aiModule, ragModule, reportsModule, schedulesModule, uploadsModule, openapiModule, mcpModule,
    customerChatModule, leadsModule,
    // tenshi:generated-modules
]);

/** Registers APP_MODULES in the module registry (safe to call more than once). */
export function registerAppModules(): void {
    moduleRegistry.register(...APP_MODULES);
}

// Importing this file registers the modules: the app, the CLI and the tests see the same ones
registerAppModules();

