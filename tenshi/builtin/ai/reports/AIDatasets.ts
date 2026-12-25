import type { DatasetDefinition, DatasetField } from "@TenshiJS/reports/DatasetDefinition";
import { User } from "@TenshiJS/entity/User";
import { Organization } from "@TenshiJS/entity/Organization";
import { AiUsage } from "@TenshiJS/ai/entities/AiUsage";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";

/*
    3.1.25: the use of the AI in the reports (tenshi/reports/DatasetDefinition.ts): one row per call to a model. Who has
    ai.usage_organization sees the whole company; anybody else, their own. The super admin sees every company, with what it
    cost. The models are not said to a company: the levels are (as in its page of usage).
*/

const COMMON: DatasetField[] = [
    { name: "person", label: "Person", type: "text", of: "user", columns: ["first_name", "last_name"], identity: true },
    {
        // "chat:summary" and "chat:sources" are the chat
        name: "purpose", label: "Used for", type: "choice", column: "purpose", until: ":",
        choices: [
            { value: "chat", label: "Chat" }, { value: "agent", label: "Agents" }, { value: "run", label: "Agent runs" }, { value: "rag", label: "Files" },
            { value: "search", label: "Search" }, { value: "form", label: "Forms" }, { value: "report", label: "Reports" }, { value: "eval", label: "Tests" },
            { value: "eval-judge", label: "Marks of the tests" }, { value: "customer_chat", label: "Chat with your customers" }, { value: "structured", label: "Tasks" },
            { value: "embed", label: "Search by meaning" }, { value: "embeddings", label: "Preparing the search" },
        ],
    },
    {
        name: "tier", label: "Level", type: "choice", column: "tier",
        choices: [{ value: "standard", label: "Standard" }, { value: "advanced", label: "Advanced" }],
    },
    { name: "credits", label: "Credits", type: "number", column: "credits" },
    { name: "tokens", label: "Tokens", type: "number", column: "total_tokens" },
    { name: "seconds", label: "Seconds", type: "number", column: "latency_ms", divide: 1000 },
    { name: "state", label: "Result", type: "choice", column: "status", choices: [{ value: "ok", label: "Right" }, { value: "error", label: "Error" }] },
    { name: "date", label: "Date", type: "date", column: "created_date" },
];

export const AI_DATASETS: DatasetDefinition[] = [
    {
        name: "ai_usage", entity: AiUsage, scope: "company", permission: "ai.usage_organization", own: { column: "user_id" },
        label: "Use of the AI", description: "Each use of the AI, whether it worked or had an error: who asked, for what, and the credits it spent", date: "date",
        relations: [{ name: "user", entity: User, on: "user_id" }],
        fields: COMMON,
    },
    {
        name: "ai_usage_all", entity: AiUsage, scope: "platform", when: isMultiTenant,
        label: "Use of the AI by company", description: "Each call to a model in every company: the model, the credits and what it cost", date: "date",
        relations: [{ name: "user", entity: User, on: "user_id" }, { name: "company", entity: Organization, on: "organization_id" }],
        fields: [
            { name: "company", label: "Company", type: "text", of: "company", column: "name", identity: true },
            ...COMMON,
            { name: "model", label: "Model", type: "text", column: "model" },
            { name: "provider", label: "Provider", type: "text", column: "provider" },
            { name: "cost", label: "Cost (USD)", type: "number", column: "cost_usd" },
        ],
    },
];
