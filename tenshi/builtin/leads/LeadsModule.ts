import { Lead } from "@TenshiJS/entity/Lead";
import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import LeadRoutes from "@TenshiJS/builtin/leads/routers/LeadRoutes";
import { leadPrivacyHandler } from "@TenshiJS/builtin/leads/privacy/LeadPrivacy";
import { declareLeadNotices } from "@TenshiJS/builtin/leads/services/LeadNotices";
import { LeadService } from "@TenshiJS/builtin/leads/services/LeadService";

/**
 * Module leads: the people who left their email on the landing page (they want a demo, or a place on the waiting list), for a SaaS that
 * is not sold with a sign-up button. They belong to the platform, never to a company. Off by default (MODULES.leads).
 */
export const leadsModule = defineModule({
    name: "leads",
    version: "2.2.0",
    description: "The contacts of the landing page: who asked for a demo or joined the waiting list",
    enabledByDefault: false,
    dependsOn: ["notification"],
    routes: () => [new LeadRoutes()],
    entities: [Lead],
    migrations: [coreModuleMigrationsDir("leads")],
    onLoad: () => declareLeadNotices(),
    jobs: [
        { name: "tenshi:purge-leads", cron: "50 4 * * *", handler: async () => { await new LeadService().purge(); } },
    ],
    privacy: [leadPrivacyHandler],
    permissions: [{ module: "LEAD", actions: ["GET_ALL", "UPDATE", "DELETE"], description: "Read, follow and delete the contacts of the landing page" }],
    auditedActions: ["lead.updated", "lead.deleted"],
});
