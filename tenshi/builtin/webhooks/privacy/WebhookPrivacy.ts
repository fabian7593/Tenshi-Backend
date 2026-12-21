import { WebhookEndpoint } from "@TenshiJS/entity/WebhookEndpoint";
import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";
import { endpointToResponse } from "@TenshiJS/builtin/webhooks/dtos/WebhookDTO";

/*
    The webhook destinations of a person (the ones without a company): exported without their secret; deleted with their deliveries
    when the account is deleted. Phase 4: the destinations of a company are of the company, whoever created them: they stay (their
    secret is bound to the company, not to the person).
*/
export const webhookPrivacyHandler: PrivacyHandler = {
    name: "webhooks",

    async export({ userId, manager }) {
        const rows: any[] = await manager.query("SELECT * FROM webhook_endpoints WHERE user_id = ? AND organization_id IS NULL ORDER BY id", [userId]);
        return rows.map(row => endpointToResponse(Object.assign(new WebhookEndpoint(), row, { is_active: Boolean(Number(row.is_active)) })));
    },

    async erase({ userId, manager }) {
        await manager.query("DELETE d FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id WHERE e.user_id = ? AND e.organization_id IS NULL", [userId]);
        await manager.query("DELETE FROM webhook_endpoints WHERE user_id = ? AND organization_id IS NULL", [userId]);
    },
};
