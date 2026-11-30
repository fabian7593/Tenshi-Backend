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

import { DataSource } from 'typeorm';

async function deleteDB() {
  // The name goes into the SQL text: only a plain database name is accepted
  if (!/^[A-Za-z0-9_$-]{1,64}$/.test(config.DB.NAME)) {
    throw new Error(`DB.NAME "${config.DB.NAME}" is not a valid database name`);
  }
  // Step 1: Connect to MySQL without specifying a database
  const tempDataSource = new DataSource({
      type: config.DB.TYPE, // Type of the database
      host: config.DB.HOST, // Host of the database
      port: config.DB.PORT, // Port of the database
      username: config.DB.USER, // Usertitle for the database
      password: config.DB.PASSWORD, // Password for the database
  });

  await tempDataSource.initialize();

  // Step 2: Create the database if it does not exist
  await tempDataSource.query(`DROP DATABASE \`${config.DB.NAME}\``);
  await tempDataSource.destroy(); 
}



async function runSeed() {
    // Dropping the database is only for development
    if (process.env.NODE_ENV === "production") {
        throw new Error("npm run delete refuses to drop the database with NODE_ENV=production");
    }

    await deleteDB();
    console.log("Drop DB done!");
}

runSeed().catch((error) => { console.error(error?.message ?? error); process.exitCode = 1; });