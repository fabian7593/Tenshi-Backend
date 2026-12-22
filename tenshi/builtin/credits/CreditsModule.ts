import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { isModuleActive, isModuleEnabled } from "@TenshiJS/modules/ModuleRegistry";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from "@TenshiJS/entity/CreditRecords";
import { CreditPack } from "@TenshiJS/entity/CreditPack";
import { AiCreditRate } from "@TenshiJS/entity/AiCreditRate";
import { BillingPeriodEventPayload } from "@TenshiJS/events/TenshiEvents";
import { useCreditMeter } from "@TenshiJS/ai/usage/CreditMeter";
import { creditService, setReservationCheck } from "@TenshiJS/credits/CreditService";
import { PAUSE_AT_PERCENT_METRIC, runBudgetCheck } from "@TenshiJS/credits/CreditBudget";
import { isAIPieceOn } from "@TenshiJS/ai/AIFeatures";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { organizationOwner, userOwner } from "@TenshiJS/credits/CreditOwner";
import { autoPayService, registerAutoPay } from "@TenshiJS/credits/AutoPay";
import { CreditAutoPay } from "@TenshiJS/entity/CreditAutoPay";
import { registerAutoPayNotices } from "@TenshiJS/builtin/notification/subscribers/AutoPayNotices";
import { registerCreditCapNotices } from "@TenshiJS/builtin/notification/subscribers/CreditCapNotices";
import { registerCreditNotices } from "@TenshiJS/builtin/notification/subscribers/CreditNotices";
import { creditCaps } from "@TenshiJS/credits/CreditCaps";
import { FreePlanCredits } from "@TenshiJS/credits/FreePlanCredits";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { CreditCap } from "@TenshiJS/entity/CreditCap";
import { DatabaseCreditMeter } from "@TenshiJS/credits/DatabaseCreditMeter";
import { registerCreditPurchases } from "@TenshiJS/credits/CreditPurchases";
import { seedCreditRates } from "@TenshiJS/credits/CreditSeeder";
import { seedCreditActions } from "@TenshiJS/credits/CreditActions";
import { CreditActionPrice } from "@TenshiJS/entity/CreditActionPrice";
import CreditActionPriceRoutes, { CREDIT_ACTION_PRICE_MODULE } from "@TenshiJS/builtin/credits/routers/CreditActionPriceRoutes";
import CreditRoutes, { CREDITS_ADJUST_PERMISSION, CREDITS_READ_PERMISSION } from "@TenshiJS/builtin/credits/routers/CreditRoutes";
import CreditPackRoutes, { CREDIT_PACK_MODULE } from "@TenshiJS/builtin/credits/routers/CreditPackRoutes";
import AiCreditRateRoutes, { AI_CREDIT_RATE_MODULE } from "@TenshiJS/builtin/credits/routers/AiCreditRateRoutes";
import { creditPrivacyHandler } from "@TenshiJS/builtin/credits/privacy/CreditPrivacy";

/** The credits of the plan for each period that starts (once per period: the key of the ledger is the period). */
function grantPeriod(event: BillingPeriodEventPayload): Promise<boolean> {
    return creditService().grantPeriod(event);
}

/**
 * Module credits: the AI credits of each owner (the user, or the organization in
 * multi-tenant mode) in a wallet with an insert-only ledger; the credits of the plan for each
 * period, packs bought with the payments, a rate in credits for each model, and a reservation
 * around every call to a model (tenshi/credits). Off: the AI works as before and needs no credits;
 * the data stays. 2.1p.2: any action of the application may cost credits too (declareCreditAction + spendCredits, priced by the
 * platform in credit_action_prices).
 */
export const creditsModule = defineModule({
    name: "credits",
    version: "2.0.0",
    description: "AI credits: wallets, ledger, credits of the plans, packs and rates of the models",
    dependsOn: ["billing"],
    routes: () => [new CreditRoutes(), new CreditPackRoutes(), new AiCreditRateRoutes(), new CreditActionPriceRoutes()],
    disabledMessage: ConstMessagesJson.CREDITS_DISABLED,
    entities: [CreditWallet, CreditLedgerEntry, CreditReservation, CreditLot, CreditPack, AiCreditRate, CreditActionPrice, CreditAutoPay, CreditCap],
    // Multi-tenant: the wallet and its rows are of the organization (packs, rates and the prices of the actions are of the platform)
    tenantEntities: [CreditWallet, CreditLedgerEntry, CreditReservation, CreditLot, CreditAutoPay],
    migrations: [coreModuleMigrationsDir("credits")],
    jobs: [
        // Reservations of calls that never ended are released; what is left of the periods that ended expires
        // 3.1.3: then the automatic payments that are due (top-ups, tranches of the overage, debts of a month that ended)
        { name: "tenshi:credits", cron: "*/5 * * * *", handler: async () => {
            const result = await creditService().runMaintenance();
            if (isModuleActive("payments")) await autoPayService().runMaintenance();
            return result;
        } },
    ],
    subscribers: (bus) => {
        // The durable queue when it is on (retried, it survives a restart); else in the same process
        if (isModuleEnabled("queue")) {
            bus.onDurable("billing.period_started", grantPeriod, { name: "credits:period-grant" });
        } else {
            bus.on("billing.period_started", grantPeriod, { name: "credits:period-grant" });
        }
        // The month of the free plan at once (the job looks every 5 minutes): a new company, or a person who signs in for the first time
        const firstFreeMonth = async (ownerId: string): Promise<void> => {
            await new FreePlanCredits(creditService()).grantNow(ownerId);
        };
        bus.on("organization.created", async (event) => {
            if (isMultiTenant()) await firstFreeMonth(event.organizationId);
        }, { name: "credits:free-plan-new-company" });
        bus.on("user.logged_in", async (event) => {
            if (!isMultiTenant()) await firstFreeMonth(event.userId);
        }, { mode: "async", name: "credits:free-plan-sign-in" });
        // 3.1.3: what a plan kept for the next period is lost when the plan goes down, is canceled now or expires
        const ownerOf = (event: { organizationId?: string | null; userId: string }) =>
            event.organizationId ? organizationOwner(event.organizationId) : userOwner(event.userId);
        bus.on("subscription.changed", async (event) => {
            if (event.kind === "downgrade") await creditService().forfeitRollover(ownerOf(event), "the plan went down: the credits kept from earlier periods are lost");
        }, { name: "credits:rollover-lost-on-downgrade" });
        bus.on("subscription.canceled", async (event) => {
            if (!event.atPeriodEnd) await creditService().forfeitRollover(ownerOf(event), "the plan was canceled: the credits kept from earlier periods are lost");
        }, { name: "credits:rollover-lost-on-cancel" });
        bus.on("subscription.expired", async (event) => {
            await creditService().forfeitRollover(ownerOf(event), "the plan ended: the credits kept from earlier periods are lost");
        }, { name: "credits:rollover-lost-on-expiry" });
        // 3.1.3: the payer of an automatic payment that paused is told (notice and email)
        registerAutoPayNotices(bus);
        // 3.1.5: a monthly cap that refused a call (the person; the cap of the wallet also tells who pays)
        registerCreditCapNotices(bus);
        // 3.1.27: the credits of a company ran out, and the ones somebody bought expire soon (the people who pay)
        registerCreditNotices(bus);
    },
    // Every AI call goes through the meter, and a payment of a pack gives its credits. A run of
    // agents pauses before the call that would pass the percent of the credits of the period
    onLoad: () => {
        useCreditMeter(new DatabaseCreditMeter(creditService()));
        registerCreditPurchases(creditService());
        // 3.1.5: the monthly caps of the owner first (the cap of the wallet, of the role, of the person), then the budget of a run
        const caps = creditCaps().check();
        const budget = runBudgetCheck(creditService().repository);
        setReservationCheck(async (state) => {
            await caps(state);
            await budget(state);
        });
        // 3.1.3: top-up and overage (the hooks of the credits and what their payments say)
        registerAutoPay();
    },
    // The default rate of the models without a rate of their own, and (2.1p.2) the actions the code declared that have no price
    // yet (declareCreditAction; a price that exists is never overwritten: the platform may have changed it)
    seed: async (dataSource) => {
        await seedCreditRates(dataSource);
        await seedCreditActions(dataSource);
    },
    privacy: [creditPrivacyHandler],
    creditTypes: [{ type: "ai", group: "ai" }],
    // Where a run of agents pauses to ask before it goes on (CreditBudget.ts)
    planLimits: [{ metric: PAUSE_AT_PERCENT_METRIC, group: "ai", max: 100, whenEmpty: "default", available: () => isModuleActive("ai") && isAIPieceOn("agents"),
                   defaultValue: () => ConfigManager.getInstance().getConfig().AI.CREDITS.PAUSE_AT_PERCENT }],
    permissions: [
        { module: CREDIT_PACK_MODULE, actions: ["CREATE", "UPDATE", "DELETE", "GET_BY_ID", "GET_ALL"], description: "Manage the packs of AI credits", scoped: false, scope: "platform" },
        { module: AI_CREDIT_RATE_MODULE, actions: ["CREATE", "UPDATE", "DELETE", "GET_BY_ID", "GET_ALL"], description: "Manage the AI credit rates of the models", scoped: false, scope: "platform" },
        { module: CREDIT_ACTION_PRICE_MODULE, actions: ["UPDATE", "GET_BY_ID", "GET_ALL"], description: "Manage what each action costs in credits", scoped: false, scope: "platform" },
        { key: CREDITS_READ_PERMISSION, description: "See the AI credit wallet and ledger of any user or organization", scope: "platform" },
        { key: CREDITS_ADJUST_PERMISSION, description: "Add or take AI credits of a wallet (an adjustment, always audited)", scope: "platform" },
    ],
    auditedActions: [
        "credit_pack.created", "credit_pack.updated", "credit_pack.deleted",
        "ai_credit_rate.created", "ai_credit_rate.updated", "ai_credit_rate.deleted",
        "credit_action_price.updated",
        "credits.adjusted",
    ],
});
