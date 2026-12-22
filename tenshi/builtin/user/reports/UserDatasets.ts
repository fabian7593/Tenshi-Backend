import type { DatasetDefinition } from "@TenshiJS/reports/DatasetDefinition";
import { countryChoices, languageChoices } from "@TenshiJS/reports/ReportChoices";
import { User } from "@TenshiJS/entity/User";

/* 3.1.25: the accounts in the reports of the super admin (tenshi/reports/DatasetDefinition.ts). */
export const USER_DATASETS: DatasetDefinition[] = [
    {
        name: "accounts", entity: User, scope: "platform",
        label: "Accounts", description: "The people with an account: their state, their country and their last visit", date: "created",
        where: [{ column: "is_deleted", is: 0 }],
        fields: [
            { name: "person", label: "Person", type: "text", columns: ["first_name", "last_name"] },
            {
                name: "status", label: "Status", type: "choice", column: "account_status",
                choices: [{ value: "active", label: "Active" }, { value: "pending", label: "Pending" }, { value: "suspended", label: "Suspended" }, { value: "closed", label: "Closed" }],
            },
            { name: "country", label: "Country", type: "choice", column: "country_iso_code", choices: countryChoices },
            { name: "language", label: "Language", type: "choice", column: "language", choices: languageChoices },
            { name: "two_steps", label: "Sign-in in two steps", type: "boolean", column: "two_factor_enabled" },
            { name: "created", label: "Created", type: "date", column: "created_date" },
            { name: "last_visit", label: "Last visit", type: "date", column: "last_login_at" },
            { name: "email", label: "Email", type: "text", column: "email", sensitive: true },
        ],
    },
];
