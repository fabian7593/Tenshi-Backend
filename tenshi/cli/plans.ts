/*
    npm run tenshi plans -- apply --file=plans.json [--dry-run]     (node build/tenshi/cli/plans.js apply ...)
    npm run tenshi plans -- export [--file=plans.json] [--force]

    What the SaaS sells, in one file without secrets: the plans, their prices, limits and features, the coupons, the packs of credits and
    the price in credits of each action. apply compares the file with the database, says what changes and makes it in one transaction
    (all or nothing); the second run of the same file changes nothing, and nothing is ever deleted. export writes the file from the
    database. The server does not need a restart: the plans are read again when they change. Every change is in the audit, as made by
    the system. The rules of the file are in tenshi/billing/PlanFile.ts. Never prints passwords or secrets.
*/
import '../aliases';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { maskSecretsForLog } from '@TenshiJS/utils/httpUtils';
import { PLANS_USAGE, parsePlansCommand, runPlansCommand } from '@TenshiJS/billing/PlanFile';

(async () => {
    const command = parsePlansCommand(process.argv.slice(2), process.env);
    if (command === null) throw new Error(PLANS_USAGE.join('\n'));
    const config = ConfigManager.getInstance().getConfig();
    // Loaded after the configuration: the modules read it when they are imported
    const { loadAppModules } = await import('@TenshiJS/app/Composition');
    loadAppModules();
    const { Database } = await import('@TenshiJS/persistance/TypeORMConnection');
    const { connectForMaintenance } = await import('@TenshiJS/persistance/Setup');
    const { MigrationRunner } = await import('@TenshiJS/persistance/MigrationRunner');
    const { applicationEntities } = await import('@TenshiJS/app/Entities');
    const { isModuleEnabled } = await import('@TenshiJS/modules/ModuleRegistry');
    const { registerAuditSubscribers } = await import('@TenshiJS/audit/AuditSubscribers');
    const { PlanFileService } = await import('@TenshiJS/builtin/billing/services/PlanFileService');
    const { CouponFileService } = await import('@TenshiJS/builtin/billing/services/CouponFileService');
    const { CreditFileService } = await import('@TenshiJS/builtin/credits/services/CreditFileService');

    if (!isModuleEnabled('billing')) throw new Error('The module billing is off, so there are no plans: npm run tenshi module enable billing, then npm run setup');
    const dataSource = await connectForMaintenance(applicationEntities(config));
    let code = 1;
    try {
        if ((await new MigrationRunner(dataSource).pending()).length > 0) throw new Error('The database has pending migrations: run npm run setup first');
        registerAuditSubscribers();
        const parts = [new PlanFileService(), new CouponFileService(), ...(isModuleEnabled('credits') ? [new CreditFileService()] : [])];
        code = await runPlansCommand(command, parts, line => console.log(line));
    } finally {
        await Database.closeConnection();
    }
    process.exit(code);
})().catch((error: any) => {
    console.error(`\n${maskSecretsForLog(String(error?.message ?? error))}`);
    process.exit(1);
});
