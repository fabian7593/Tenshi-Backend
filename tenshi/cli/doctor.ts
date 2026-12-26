/*
    CLI: npm run doctor   (node build/tenshi/cli/doctor.js)
*/
//*************************************** */
//   npm run doctor | npm run tenshi doctor
//*************************************** */
// Reads the database the configuration points to (TENSHI_ENV_FILE, .env and the TENSHI_* variables, like the server) and says what
// is damaged and the exact command that repairs it. Today: the FULLTEXT index of the RAG (rag_chunks), the fonts of the receipt PDF
// (PAYMENTS.RECEIPTS.FONTS: Chinese and Japanese need one), the prices per seat that cannot be sold because seats are off and, on PostgreSQL and
// SQL Server, the version of the server and the settings of the database. It only reads, it works with the modules that are off too, and it exits
// with 1 when it finds a problem. It never prints passwords or secrets.
import '../aliases';

(async () => {
    const { Database } = await import('@TenshiJS/persistance/TypeORMConnection');
    const { connectForMaintenance } = await import('@TenshiJS/persistance/Setup');
    const { applicationEntities } = await import('@TenshiJS/app/Entities');
    const { default: ConfigManager } = await import('@TenshiJS/config/ConfigManager');
    const { runDoctor } = await import('@TenshiJS/persistance/Doctor');
    let problems = 0;
    try {
        const dataSource = await connectForMaintenance(applicationEntities(ConfigManager.getInstance().getConfig()));
        for (const finding of await runDoctor(dataSource)) {
            if (finding.level === 'problem') problems++;
            const label = finding.level === 'ok' ? 'ok     ' : finding.level === 'problem' ? 'PROBLEM' : 'note   ';
            console.log(`  ${label} ${finding.check}: ${finding.message}`);
        }
    } finally {
        await Database.closeConnection();
    }
    console.log(problems === 0 ? 'OK: no problems.' : `FAILED: ${problems} problem(s).`);
    process.exit(problems === 0 ? 0 : 1);
})().catch((error: any) => {
    console.error(`\nIt failed: ${String(error?.message ?? error)}`);
    process.exit(1);
});
