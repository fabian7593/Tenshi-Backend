import { defineModule } from "@TenshiJS/modules/defineModule";
import { Consent } from "@TenshiJS/entity/Consent";
import PrivacyRoutes from "@TenshiJS/builtin/privacy/routers/PrivacyRoutes";
import { consentPrivacyHandler } from "@TenshiJS/builtin/privacy/handlers/ConsentPrivacy";

/**
 * Core module privacy: the consents of each user, the export of its data and the deletion of its
 * account. Always on: the export and the erasure are rights of the users (it helps to comply with
 * laws such as Costa Rica's Ley 8968 or the GDPR; it does not guarantee it), and the registration
 * saves the consents.
 */
export const privacyModule = defineModule({
    name: "privacy",
    version: "2.0.0",
    description: "Consents, export of the personal data and deletion of the account",
    core: true,
    routes: () => [new PrivacyRoutes()],
    entities: [Consent],
    privacy: [consentPrivacyHandler],
    auditedActions: ["consent.granted", "consent.revoked", "privacy.data_exported", "privacy.account_deleted"],
});
