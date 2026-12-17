/*
    CLI: gives the exam of the agents to a model (npm run ai:exam) and says whether it may work in the application.
*/
//*************************************** */
//   npm run ai:exam -- [--profile=name] [--runs=N] [--task=id] [--save] [--json]
//*************************************** */
// 3.1.23 (the logic is tenshi/ai/agents/exam/ExamCli.ts). It uses the AI profiles of the configuration. The module
// credits is off here: the platform pays the exam. Exit code 1 when the model does not pass.
import '../aliases';
import { loadAppModules } from '@TenshiJS/app/Composition';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { parseExamArgs, runExamCommand } from '@TenshiJS/ai/agents/exam/ExamCli';

// The modules of the application may add their own tasks (registerExamTask)
loadAppModules();

(async () => {
    const command = parseExamArgs(process.argv.slice(2));
    if (command.save) await Database.getInstance();
    try {
        process.exitCode = await runExamCommand(command, line => console.log(line));
    } finally {
        if (Database.current() !== null) await Database.closeConnection();
    }
})().then(() => process.exit(process.exitCode ?? 0)).catch((error: any) => {
    console.error(`\nThe exam could not run: ${String(error?.message ?? error)}`);
    process.exit(1);
});
