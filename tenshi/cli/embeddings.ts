/*
    CLI: downloads the local embeddings model (npm run embeddings:download), checking its files.
*/
//*************************************** */
//   npm run embeddings:download [-- --yes]  (node build/tenshi/cli/embeddings.js download)
//*************************************** */
// Copies the files of the local embedding model (EMBEDDINGS.LOCAL: MODEL, PATH, MODEL_FILE) from Hugging
// Face into its folder. Without --yes it only says what it would download, from where, its size and its
// license: downloading hundreds of MB is a decision of the owner of the server. Files already there are kept.
import '../aliases';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { downloadLocalModel, huggingFaceFileUrl, localModelFiles, missingLocalModelFiles, RECOMMENDED_LOCAL_MODEL } from '@TenshiJS/embeddings/LocalModelFiles';

(async () => {
    const args = process.argv.slice(2);
    const settings = ConfigManager.getInstance().getConfig().EMBEDDINGS.LOCAL;
    const folder = localModelFiles(settings).folder;
    const recommended = settings.MODEL === RECOMMENDED_LOCAL_MODEL.model;

    console.log(`Model:   ${settings.MODEL}${recommended ? ` (${RECOMMENDED_LOCAL_MODEL.license}, about ${RECOMMENDED_LOCAL_MODEL.megabytes} MB)` : ''}`);
    console.log(`From:    ${huggingFaceFileUrl(settings.MODEL, settings.MODEL_FILE).replace(/\/resolve\/.*$/, '')}`);
    console.log(recommended
        ? `Version: commit ${RECOMMENDED_LOCAL_MODEL.pins.revision}; the SHA-256 of every file is checked`
        : 'Version: latest (this model has no pinned hashes: its files are NOT verified)');
    console.log(`Folder:  ${folder}`);
    const missing = missingLocalModelFiles(settings);
    if (missing.length === 0) {
        console.log('The model is already there: nothing to download.');
        process.exit(0);
    }
    if (!args.includes('--yes') && !args.includes('-y')) {
        console.log(`Missing: ${missing.join(', ')}. Nothing was downloaded: run it again with -- --yes to download them.`);
        process.exit(0);
    }
    await downloadLocalModel(settings);
    console.log('Done: set MODULES.embeddings to true (EMBEDDINGS.PROVIDER "local") and start again.');
    process.exit(0);
})().catch((error: any) => {
    console.error(`\nThe download failed: ${String(error?.message ?? error)}`);
    process.exit(1);
});
