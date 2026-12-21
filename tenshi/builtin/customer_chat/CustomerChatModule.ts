import { CustomerChatSettings } from "@TenshiJS/entity/CustomerChatSettings";
import { CustomerChatConversation } from "@TenshiJS/entity/CustomerChatConversation";
import { CustomerChatMessage } from "@TenshiJS/entity/CustomerChatMessage";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import CustomerChatRoutes from "@TenshiJS/builtin/customer_chat/routers/CustomerChatRoutes";
import { customerChatPrivacyHandler } from "@TenshiJS/builtin/customer_chat/privacy/CustomerChatPrivacy";
import { declareCustomerChatNotices } from "@TenshiJS/builtin/customer_chat/services/CustomerChatNotices";
import { purgeCustomerChat } from "@TenshiJS/builtin/customer_chat/services/CustomerChatPurge";
import { moveCustomerChatSpaces } from "@TenshiJS/builtin/customer_chat/services/CustomerChatTenancy";
import { CUSTOMER_CHAT_FEATURE, CUSTOMER_CHAT_MANAGE_PERMISSION, CUSTOMER_CHAT_METRIC } from "@TenshiJS/builtin/customer_chat/utils/CustomerChatPermissions";

/**
 * Module customer_chat (spec 130, 5.10): the chat for the customers of your customer. A company of the SaaS puts a chat on its website
 * (one line to paste, or its own page) and its visitors, who have no account, ask; the AI answers only from the sources the company
 * chose, with its rules always on, and the company pays with its credits. Off by default (MODULES.customer_chat).
 */
export const customerChatModule = defineModule({
    name: "customer_chat",
    version: "2.1.0",
    description: "A chat for the visitors of the website of each company, answered by the AI from the sources of the company",
    enabledByDefault: false,
    dependsOn: ["ai", "rag"],
    routes: () => [new CustomerChatRoutes()],
    entities: [CustomerChatSettings, CustomerChatConversation, CustomerChatMessage],
    // Whose a row is: the account in single mode (tenancy:to-multi --strategy=per-user), and the conversations follow their chat
    tenantEntities: [
        { entity: CustomerChatSettings, ownedBy: { userColumn: "user_id" } },
        { entity: CustomerChatConversation, ownedBy: { parent: CustomerChatSettings, column: "space", parentColumn: "space" } },
        { entity: CustomerChatMessage, ownedBy: { parent: CustomerChatConversation, column: "conversation_id" } },
    ],
    // The space of each chat follows the sources of its company when the data moves between the two modes
    tenancyMoved: moveCustomerChatSpaces,
    migrations: [coreModuleMigrationsDir("customer_chat")],
    onLoad: () => declareCustomerChatNotices(),
    jobs: [
        { name: "tenshi:purge-customer-chat", cron: "40 4 * * *", handler: async () => { await purgeCustomerChat(); } },
    ],
    privacy: [customerChatPrivacyHandler],
    planFeatures: [{ code: CUSTOMER_CHAT_FEATURE, group: "connections", available: () => ConfigManager.getInstance().getConfig().CUSTOMER_CHAT.BY_PLAN }],
    planLimits: [{ metric: CUSTOMER_CHAT_METRIC, group: "connections" }],
    permissions: [
        {
            key: CUSTOMER_CHAT_MANAGE_PERMISSION, scope: "organization", grantTo: ["admin", "owner"],
            description: "Set up the chat for the customers of the company (what it reads, where it opens, its limit), read the conversations of its visitors and delete them (multi-tenant)",
        },
    ],
    auditedActions: ["customer_chat.updated", "customer_chat.key_rotated", "customer_chat.conversation_deleted"],
});
