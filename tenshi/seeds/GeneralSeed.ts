/*
    Script that seeds the base data: permissions, roles, the super admin... (npm run seed).
*/
//*************************************** */
//    npm run seed: sample data of the UDC module
//*************************************** */
// The schema comes from the migrations (npm run setup / npm run migration:run): this seed only
// writes data, and it can run again (upsert by code).
import '../aliases';
import ConfigManager from '@TenshiJS/config/ConfigManager';

//set configuration first time
// tenshi-config.json, tenshi-config.prod.json with NODE_ENV=production, or TENSHI_CONFIG (plus the TENSHI_* overrides)
const config = ConfigManager.getInstance().getConfig();

async function runSeed() {
    const { Database } = await import('@TenshiJS/persistance/TypeORMConnection');
    const { applicationEntities } = await import('@TenshiJS/app/Entities');
    const { UnitDynamicCentral } = await import('@TenshiJS/entity/UnitDynamicCentral');

    // Connects like the app: it stops with the command to run when migrations are pending
    const dataSource = await Database.getInstance(applicationEntities(config));
    try {
        /*
            Unit Dynamic Central Data Set
        */
        const udcRepository = dataSource.getRepository(UnitDynamicCentral);

        // Categories (a type of UDC.TYPES in tenshi-config.json)
        const categories = [
            { name: "General", code: "CATEGORY_GENERAL", type: "CATEGORY" },
            { name: "Support", code: "CATEGORY_SUPPORT", type: "CATEGORY" },
            { name: "Sales", code: "CATEGORY_SALES", type: "CATEGORY" },
        ];
        await udcRepository.upsert(categories, ["code"]);

        // The reasons to cancel a subscription are NOT here: the only list is CANCEL_REASONS (tenshi/events/TenshiEvents.ts), which
        // GET /app/capabilities gives to the cancel form (billing.cancel_reasons)

        console.log("General seed done!");
    } finally {
        await Database.closeConnection();
    }
}

runSeed().catch((error) => { console.error(error?.message ?? error); process.exitCode = 1; });
