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

        // Reasons to cancel a subscription (a type the module billing declares)
        const cancelReasons = [
            { name: "Too expensive", code: "CANCEL_TOO_EXPENSIVE", type: "SUBSCRIPTION_CANCEL_REASON" },
            { name: "Not using it", code: "CANCEL_NOT_USING", type: "SUBSCRIPTION_CANCEL_REASON" },
            { name: "Missing a feature", code: "CANCEL_MISSING_FEATURE", type: "SUBSCRIPTION_CANCEL_REASON" },
            { name: "Other", code: "CANCEL_OTHER", type: "SUBSCRIPTION_CANCEL_REASON" },
        ];
        await udcRepository.upsert(cancelReasons, ["code"]);

        console.log("General seed done!");
    } finally {
        await Database.closeConnection();
    }
}

runSeed().catch((error) => { console.error(error?.message ?? error); process.exitCode = 1; });
