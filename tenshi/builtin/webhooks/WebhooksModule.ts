import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { WebhookEndpoint } from "@TenshiJS/entity/WebhookEndpoint";
import { WebhookDelivery } from "@TenshiJS/entity/WebhookDelivery";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { purgeOldWebhookDeliveries, registerWebhookJobs, subscribeWebhookDispatcher } from "@TenshiJS/webhooks";
import { WEBHOOKS_FEATURE, webhooksByPlan } from "@TenshiJS/webhooks/WebhookAccess";
import WebhookRoutes from "@TenshiJS/builtin/webhooks/routers/WebhookRoutes";
import { webhookPrivacyHandler } from "@TenshiJS/builtin/webhooks/privacy/WebhookPrivacy";
import { declareWebhookNotices, subscribeWebhookNotices } from "@TenshiJS/builtin/webhooks/services/WebhookNotices";
import { WEBHOOK_MANAGE_PERMISSION } from "@TenshiJS/builtin/webhooks/utils/WebhookPermissions";
import { moveWebhookDestinations } from "@TenshiJS/builtin/webhooks/services/WebhookTenancy";

/**
 * Module webhooks: signed HTTP calls to the endpoints the users register, for the events of
 * WEBHOOKS.EVENTS, delivered through the queue. Phase 4: the destinations of a company are rows of the company (organization_id);
 * the ones of the platform and of a person without companies have none.
 */
export const webhooksModule = defineModule({
    name: "webhooks",
    version: "2.0.0",
    description: "Outgoing webhooks signed with HMAC, with retries",
    dependsOn: ["queue"],
    routes: () => [new WebhookRoutes()],
    disabledMessage: ConstMessagesJson.WEBHOOKS_DISABLED,
    entities: [WebhookEndpoint, WebhookDelivery],
    tenantEntities: [{ entity: WebhookEndpoint, column: "organization_id", ownedBy: { userColumn: "user_id" } }],
    // The destinations of the super admin stay the platform's when the data moves to multi with the strategy "shared"
    tenancyMoved: moveWebhookDestinations,
    migrations: [coreModuleMigrationsDir("webhooks")],
    jobs: [
        // The log of the outgoing webhooks older than WEBHOOKS.RETENTION_DAYS
        { name: "tenshi:purge-webhook-deliveries", cron: "55 3 * * *", handler: () => purgeOldWebhookDeliveries() },
    ],
    queueHandlers: (queue) => registerWebhookJobs(queue),
    // WEBHOOKS.EVENTS become deliveries; a destination that paused by itself is told to who manages it
    subscribers: (bus) => {
        subscribeWebhookDispatcher(undefined, bus);
        subscribeWebhookNotices(bus);
    },
    onLoad: () => declareWebhookNotices(),
    privacy: [webhookPrivacyHandler],
    planFeatures: [{ code: WEBHOOKS_FEATURE, group: "connections", available: webhooksByPlan }],
    permissions: [{
        key: WEBHOOK_MANAGE_PERMISSION, scope: "organization", grantTo: ["admin", "owner"],
        description: "Manage the webhook destinations of the active organization (or, without organizations, the own ones): add, test, pause and delete them",
    }],
});
