import type { DatasetDefinition } from "@TenshiJS/reports/DatasetDefinition";
import { planChoices } from "@TenshiJS/reports/ReportChoices";
import { User } from "@TenshiJS/entity/User";
import { Organization } from "@TenshiJS/entity/Organization";
import { Subscription } from "@TenshiJS/entity/Subscription";

/* 3.1.25: the subscriptions in the reports of the super admin (tenshi/reports/DatasetDefinition.ts). */
export const SUBSCRIPTION_DATASETS: DatasetDefinition[] = [
    {
        name: "subscriptions", entity: Subscription, scope: "platform",
        label: "Subscriptions", description: "Who has or had each plan, its state, and when it began and ended", date: "created",
        relations: [{ name: "user", entity: User, on: "user_id" }, { name: "company", entity: Organization, on: "tenant_id" }],
        fields: [
            { name: "plan", label: "Plan", type: "choice", column: "plan_code", choices: planChoices },
            {
                name: "status", label: "Status", type: "choice", column: "status",
                choices: [
                    { value: "trialing", label: "On trial" }, { value: "active", label: "Active" }, { value: "past_due", label: "Payment pending" },
                    { value: "canceled", label: "Canceled" }, { value: "expired", label: "Expired" },
                ],
            },
            { name: "company", label: "Company", type: "text", of: "company", column: "name", identity: true },
            { name: "person", label: "Person", type: "text", of: "user", columns: ["first_name", "last_name"], identity: true },
            { name: "quantity", label: "Quantity", type: "number", column: "quantity" },
            { name: "complimentary", label: "Given for free", type: "boolean", column: "complimentary" },
            { name: "created", label: "Began", type: "date", column: "created_date" },
            { name: "renews", label: "Renews on", type: "date", column: "current_period_end" },
            { name: "ended", label: "Ended on", type: "date", column: "ended_at" },
        ],
    },
];
