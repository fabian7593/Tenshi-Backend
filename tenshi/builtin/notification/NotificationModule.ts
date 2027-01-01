import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { Notification } from "@TenshiJS/entity/Notification";
import { UserNotification } from "@TenshiJS/entity/UserNotification";
import NotificationRoutes from "@TenshiJS/builtin/notification/routers/NotificationRoutes";
import UserNotificationRoutes from "@TenshiJS/builtin/notification/routers/UserNotificationRoutes";
import NoticeChoiceRoutes from "@TenshiJS/builtin/notification/routers/NoticeChoiceRoutes";
import { registerWelcomeNotification } from "@TenshiJS/builtin/notification/subscribers/WelcomeNotificationSubscriber";
import { registerOrganizationClosingNotices } from "@TenshiJS/builtin/notification/subscribers/OrganizationClosingNotices";
import { registerOrganizationSuspensionNotices } from "@TenshiJS/builtin/notification/subscribers/OrganizationSuspensionNotices";
import { registerAiMarginNotices } from "@TenshiJS/builtin/notification/subscribers/AiMarginNotices";
import { registerBillingNotices } from "@TenshiJS/builtin/notification/subscribers/BillingNotices";
import { registerPlanFitNotices } from "@TenshiJS/builtin/notification/subscribers/PlanFitNotices";
import { registerCustomDomainNotices } from "@TenshiJS/builtin/notification/subscribers/CustomDomainNotices";
import { registerSubscriptionNotices } from "@TenshiJS/builtin/notification/subscribers/SubscriptionNotices";
import { registerTransferNotices } from "@TenshiJS/builtin/notification/subscribers/TransferNotices";
import { registerPaymentAttentionNotices } from "@TenshiJS/builtin/notification/subscribers/PaymentAttentionNotices";
import { registerAiProviderNotices } from "@TenshiJS/builtin/notification/subscribers/AiProviderNotices";
import { registerOrganizationAccessNotices } from "@TenshiJS/builtin/notification/subscribers/OrganizationAccessNotices";
import { registerConversationSharedNotices } from "@TenshiJS/builtin/notification/subscribers/ConversationSharedNotices";
import { seedSystemNotices } from "@TenshiJS/builtin/notification/utils/NoticeTexts";
import { notificationPrivacyHandler } from "@TenshiJS/builtin/notification/privacy/NotificationPrivacy";
import { registerNotificationForms } from "@TenshiJS/builtin/notification/utils/NotificationTemplateForm";

/** Sample module notification: the notifications and what each user received (with the welcome one). */
export const notificationModule = defineModule({
    name: "notification",
    version: "2.0.0",
    description: "Notifications and the notifications of each user",
    enabledByDefault: true,
    routes: () => [new NotificationRoutes(), new UserNotificationRoutes(), new NoticeChoiceRoutes()],
    entities: [Notification, UserNotification],
    migrations: [coreModuleMigrationsDir("notification")],
    // The welcome notification of every new user (when a notification WELCOME exists)
    // Plus the notices of the framework (closing of an organization...) to the people they concern
    subscribers: (bus) => {
        registerWelcomeNotification(bus);
        registerOrganizationClosingNotices(bus);
        registerOrganizationSuspensionNotices(bus);
        registerAiMarginNotices(bus);
        registerBillingNotices(bus);
        registerPlanFitNotices(bus);
        registerCustomDomainNotices(bus);
        // 2.1p.2: a plan active, changed, canceled, resumed or ended, and a refund (NOTIFICATIONS.BILLING_UPDATES_ENABLED)
        registerSubscriptionNotices(bus);
        // 3.1.27: a bank transfer was approved or rejected
        registerTransferNotices(bus);
        // 3.1.27: a payment nobody but a person can settle, and a provider of AI that refuses the platform (the people of the platform)
        registerPaymentAttentionNotices(bus);
        registerAiProviderNotices(bus);
        // 3.1.27: a company is yours now, or somebody gave you, paused or took away your access to it
        registerOrganizationAccessNotices(bus);
        // 3.2.3: somebody shared a conversation of the AI with you
        registerConversationSharedNotices(bus);
    },
    // 2.1r.2: the text of each notice in each active language, for the owner of the SaaS to read and change (see NoticeTexts.ts)
    seed: (dataSource) => seedSystemNotices(dataSource),
    // Again once every module declared its own ones: a module that loads after this one has its texts from the first start
    seedDeclared: (dataSource) => seedSystemNotices(dataSource),
    // 3.1.12: "Complete with AI" in the screen of a new notification (offered while the module ai is on)
    onLoad: () => registerNotificationForms(),
    privacy: [notificationPrivacyHandler],
    permissions: [
        { module: "NOTIFICATION", actions: ["CREATE", "UPDATE", "DELETE", "GET_BY_ID", "GET_ALL"], description: "Manage the notifications" },
        // The clients read, mark and delete their notifications; only the admin sends them
        { module: "USER_NOTIFICATION", actions: ["UPDATE", "DELETE", "GET_BY_ID", "GET_ALL"], description: "Send and read the notifications of the users", grantTo: ["admin", "client"] },
        { module: "USER_NOTIFICATION", actions: ["CREATE"], description: "Send and read the notifications of the users" },
    ],
});
