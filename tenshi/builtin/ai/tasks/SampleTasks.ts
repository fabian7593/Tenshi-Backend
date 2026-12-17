import { AITaskDefinition } from "@TenshiJS/ai/tasks/AITasks";

/*
    3.1.24: the tasks Tenshi brings (AI.TASKS.SAMPLES), as an example for the ones of the SaaS. The ones about the team are in
    the module of the companies (organization/OrganizationsModule.ts), beside the tools they use. Their texts in each
    language are in tenshi/data/json/i18n/ai.<language>.json (tasks.<name>.*).
*/
export const SAMPLE_TASKS: AITaskDefinition[] = [
    {
        name: "write-email", sample: true,
        title: "Write an email",
        description: "Ready to copy and send.",
        text: "Write an email to [recipient] about this: [topic]. Make it short, clear and friendly, with a subject line. If a fact is missing, leave a gap for me to fill instead of making it up. Give me only the email.",
        fields: [{ name: "recipient", kind: "text", max: 200 }, { name: "topic", kind: "long_text", max: 4000 }],
        uses: { general: true },
    },
    {
        name: "ask-files", sample: true,
        title: "Ask our files",
        description: "An answer from the files of the company, with where each thing comes from.",
        text: "What do our files say about [topic]? Give me the main points in a short list, with the source of each one.",
        fields: [{ name: "topic", kind: "text", max: 300 }],
        uses: { sources: true, general: false, app: false },
    },
];
