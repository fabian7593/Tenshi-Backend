/*
    CLI: maintenance of the RAG tables (npm run rag:rebuild-fulltext).
*/
//*************************************** */
//   npm run tenshi rag rebuild-fulltext   (node build/tenshi/cli/rag.js rebuild-fulltext)
//*************************************** */
// After an abrupt shutdown of MariaDB the search by words of the RAG can find nothing while the rows
// are there: this rebuilds the FULLTEXT index of rag_chunks (OPTIMIZE TABLE). No row is deleted or
// changed; it prints the number of rows before and after. It works with the module ai turned off (it is the
// maintenance of a table that exists). It never prints passwords or secrets.
import '../aliases';

(async () => {
    const [command] = process.argv.slice(2);
    if (command !== 'rebuild-fulltext') {
        throw new Error('Usage: npm run tenshi rag rebuild-fulltext');
    }
    const { rebuildRagFulltext } = await import('@TenshiJS/ai/rag/RagMaintenance');
    const { Database } = await import('@TenshiJS/persistance/TypeORMConnection');
    const { connectForMaintenance } = await import('@TenshiJS/persistance/Setup');
    const { applicationEntities } = await import('@TenshiJS/app/Entities');
    const { default: ConfigManager } = await import('@TenshiJS/config/ConfigManager');
    try {
        // Only the connection (no migrations, no seeds, whatever the modules): the table is named, not read through the entities of ai
        const dataSource = await connectForMaintenance(applicationEntities(ConfigManager.getInstance().getConfig()));
        const result = await rebuildRagFulltext(dataSource);
        console.log(`Table ${result.table}: ${result.rowsBefore} rows before, ${result.rowsAfter} after.`);
        result.messages.forEach(line => console.log(`  ${line}`));
        console.log('The FULLTEXT index was rebuilt: the search by words can find the chunks again.');
    } finally {
        await Database.closeConnection();
    }
    process.exit(0);
})().catch((error: any) => {
    console.error(`\nIt failed: ${String(error?.message ?? error)}`);
    process.exit(1);
});
