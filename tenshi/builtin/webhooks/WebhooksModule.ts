import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { WebhookEndpoint } from "@TenshiJS/entity/WebhookEndpoint";
import { WebhookDelivery } from "@TenshiJS/entity/WebhookDelivery";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { purgeOldWebhookDeliveries, registerWebhookJobs, subscribeWebhookDispatcher } from "@TenshiJS/webhooks";
import WebhookRoutes from "@TenshiJS/builtin/webhooks/routers/WebhookRoutes";
import { webhookPrivacyHandler } from "@TenshiJS/builtin/webhooks/privacy/WebhookPrivacy";

/**
 * Module webhooks: signed HTTP calls to the endpoints the users register, for the events of
 * WEBHOOKS.EVENTS, delivered through the queue.
 */
export const webhooksModule = defineModule({
    name: "webhooks",
    version: "2.0.0",
    description: "Outgoing webhooks signed with HMAC, with retries",
    dependsOn: ["queue"],
    routes: () => [new WebhookRoutes()],
    disabledMessage: ConstMessagesJson.WEBHOOKS_DISABLED,
    entities: [WebhookEndpoint, WebhookDelivery],
    migrations: [coreModuleMigrationsDir("webhooks")],
    jobs: [
        // The log of the outgoing webhooks older than WEBHOOKS.RETENTION_DAYS
        { name: "tenshi:purge-webhook-deliveries", cron: "55 3 * * *", handler: () => purgeOldWebhookDeliveries() },
    ],
    queueHandlers: (queue) => registerWebhookJobs(queue),
    // WEBHOOKS.EVENTS become deliveries
    subscribers: (bus) => subscribeWebhookDispatcher(undefined, bus),
    privacy: [webhookPrivacyHandler],
    permissions: [{ module: "WEBHOOK", actions: ["CREATE", "UPDATE", "DELETE", "GET_BY_ID", "GET_ALL"], description: "Manage the webhook endpoints" }],
});
