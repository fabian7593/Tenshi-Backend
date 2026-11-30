import { WebhookEndpoint } from "@TenshiJS/entity/WebhookEndpoint";
import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";
import { endpointToResponse } from "@TenshiJS/builtin/webhooks/dtos/WebhookDTO";

/*
    The webhook endpoints of a user: exported without their secret; deleted with their deliveries
    when the account is deleted.
*/
export const webhookPrivacyHandler: PrivacyHandler = {
    name: "webhooks",

    async export({ userId, manager }) {
        const endpoints = await manager.getRepository(WebhookEndpoint).find({ where: { user_id: userId }, order: { id: "ASC" } });
        return endpoints.map(endpointToResponse);
    },

    async erase({ userId, manager }) {
        await manager.query("DELETE d FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id WHERE e.user_id = ?", [userId]);
        await manager.query("DELETE FROM webhook_endpoints WHERE user_id = ?", [userId]);
    },
};
