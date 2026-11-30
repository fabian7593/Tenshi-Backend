/*
    CLI: maintenance of the RAG tables (npm run rag:rebuild-fulltext).
*/
//*************************************** */
//   npm run tenshi rag rebuild-fulltext   (node build/tenshi/cli/rag.js rebuild-fulltext)
//*************************************** */
// After an abrupt shutdown of MariaDB the search by words of the RAG can find nothing while the rows
// are there: this rebuilds the FULLTEXT index of rag_chunks (OPTIMIZE TABLE). No row is deleted or
// changed; it prints the number of rows before and after. It never prints passwords or secrets.
import '../aliases';

(async () => {
    const [command] = process.argv.slice(2);
    if (command !== 'rebuild-fulltext') {
        throw new Error('Usage: npm run tenshi rag rebuild-fulltext');
    }
    const { rebuildRagFulltext } = await import('@TenshiJS/ai/rag/RagMaintenance');
    const { Database } = await import('@TenshiJS/persistance/TypeORMConnection');
    try {
        const result = await rebuildRagFulltext();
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