import { EventBus, eventBus } from "tenshi/events/EventBus";
import { TenshiEventMap } from "tenshi/events/TenshiEvents";
import { AIProviderFactory } from "tenshi/ai/AIProviderFactory";
import { OAuthProviderFactory } from "tenshi/oauth/OAuthProviderFactory";
import EmailService from "tenshi/services/EmailServices/EmailService";
import { refreshFileStorageFromConfig } from "tenshi/services/FileStorage/FileStorageFactory";
import { refreshLogDirFromConfig } from "tenshi/utils/logger";
import { PaymentProviderFactory } from "tenshi/payments/PaymentProviderFactory";
import { getPermissionService } from "tenshi/rbac/PermissionService";
import { clearPasswordBlocklistCache } from "tenshi/security/PasswordBlocklist";

/*
    What changes when the configuration file changes while the server runs (ConfigManager.reload
    publishes "config.changed").

    Most of Tenshi reads the configuration on every request (rate limits, CORS, maintenance, the
    switches of MODULES, the feature flags, the JWT settings...), so the new values apply
    by themselves. The pieces below build something from the configuration and keep it; they are
    emptied here so the next request builds them again with the new values:

      AIProviderFactory      the adapters of the AI providers (keys, models, addresses)
      OAuthProviderFactory   the adapters of the login providers
      EmailService           the transporter of EMAIL.PROVIDER
      FileStorage            the local folder or the S3 client of FILE_STORAGE
      logger                 the folder of URL_FILES.SAVE_LOGS
      PermissionService      the roles in memory, when ROLES.* or SERVER.SUPER_ADMIN_ROLE change
      PaymentProviderFactory the adapters of the payment providers (keys, addresses)
      PasswordBlocklist      the words of AUTH.PASSWORD_POLICY.BLOCKLIST_FILE (read again on the next check)

    Other new pieces read their keys on every use and need nothing here: the queue worker (QUEUE.*),
    the feature flags, the plans and quotas, the outgoing webhooks (they subscribe again to the events
    of WEBHOOKS.EVENTS by themselves, see tenshi/webhooks).

    The replacements an application or a test set on purpose (useProvider, useTransporter,
    setFileStorage) are kept.
*/
export function registerConfigReactions(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("config.changed", async (event) => {
        AIProviderFactory.clearCache();
        OAuthProviderFactory.clearCache();
        PaymentProviderFactory.clearCache();
        EmailService.refreshFromConfig();
        refreshFileStorageFromConfig();
        refreshLogDirFromConfig();
        // The file of forbidden passwords is read again the next time a password is checked
        clearPasswordBlocklistCache();
        if (event.changed.some(key => key.startsWith("ROLES.") || key === "SERVER.SUPER_ADMIN_ROLE")) {
            getPermissionService().invalidate();
        }
    }, { name: "config:refresh-caches" });
}
