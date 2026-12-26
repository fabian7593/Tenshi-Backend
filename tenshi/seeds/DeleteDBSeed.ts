/*
    Script that deletes the seeded base data of a development database (npm run delete).
*/
//*************************************** */
//              Configuration
//*************************************** */
import ConfigManager from '@TenshiJS/config/ConfigManager';

//set configuration first time
// tenshi-config.json, tenshi-config.prod.json with NODE_ENV=production, or TENSHI_CONFIG (plus the TENSHI_* overrides)
const configManager = ConfigManager.getInstance();
const config = configManager.getConfig();

import { dropDatabase } from '@TenshiJS/persistance/Setup';

async function runSeed() {
    // Dropping the database is only for development
    if (process.env.NODE_ENV === "production") {
        throw new Error("npm run delete refuses to drop the database with NODE_ENV=production");
    }

    await dropDatabase(config);
    console.log("Drop DB done!");
}

runSeed().catch((error) => { console.error(error?.message ?? error); process.exitCode = 1; });