/*
    CLI: runs the AI evals of the application (npm run evals) and prints the report.
*/
//*************************************** */
//   npm run evals -- <dataset> [--ci] [--version=N] [--compare] [--baseline=M] [--out=report.json]
//*************************************** */
// The evals of the prompts of the registry (; the logic is tenshi/ai/evals/EvalCli.ts). It
// uses the AI profiles of the configuration: in a CI, set TENSHI__AI__PROVIDER=fake for the fake
// provider (no network, no cost), or a real provider to measure a real model. --version and --compare
// read the versions of the database (module prompts); without them the prompt is its seed file.
import '../aliases';
import { loadAppModules } from '@TenshiJS/app/Composition';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { needsDatabase, parseEvalArgs, runEvalCommand } from '@TenshiJS/ai/evals/EvalCli';

// The modules of the application register the prompts they offer
loadAppModules();

(async () => {
    const command = parseEvalArgs(process.argv.slice(2));
    if (needsDatabase(command)) {
        await Database.getInstance();
    }
    try {
        const { code } = await runEvalCommand(command, { log: line => console.log(line) });
        process.exitCode = code;
    } finally {
        if (Database.current() !== null) await Database.closeConnection();
    }
})().then(() => process.exit(process.exitCode ?? 0)).catch((error: any) => {
    console.error(`\nThe evals could not run: ${String(error?.message ?? error)}`);
    process.exit(1);
});
