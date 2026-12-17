import type { DatasetDefinition } from "@TenshiJS/reports/DatasetDefinition";
import { User } from "@TenshiJS/entity/User";
import { AuditLog } from "@TenshiJS/entity/AuditLog";

/* 3.1.25: the audit trail in the reports of the super admin (tenshi/reports/DatasetDefinition.ts). Its rows have no company: only the platform. */
export const AUDIT_DATASETS: DatasetDefinition[] = [
    {
        name: "activity", entity: AuditLog, scope: "platform",
        label: "Activity", description: "What was done in the platform, from the audit trail: the action, who and when", date: "date",
        relations: [{ name: "actor", entity: User, on: "actor_id" }],
        fields: [
            { name: "action", label: "Action", type: "text", column: "action" },
            { name: "entity", label: "About", type: "text", column: "entity" },
            { name: "person", label: "Person", type: "text", of: "actor", columns: ["first_name", "last_name"], identity: true },
            { name: "security", label: "Of security", type: "boolean", column: "is_security" },
            { name: "date", label: "Date", type: "date", column: "created_date" },
            { name: "ip", label: "IP address", type: "text", column: "ip_address", sensitive: true },
        ],
    },
];
