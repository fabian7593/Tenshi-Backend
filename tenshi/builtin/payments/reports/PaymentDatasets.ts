import type { DatasetDefinition, DatasetField } from "@TenshiJS/reports/DatasetDefinition";
import { planChoices } from "@TenshiJS/reports/ReportChoices";
import { User } from "@TenshiJS/entity/User";
import { Organization } from "@TenshiJS/entity/Organization";
import { Payment } from "@TenshiJS/entity/Payment";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";

/*
    3.1.25: the payments in the reports (tenshi/reports/DatasetDefinition.ts). A company sees the ones it made, with the permission of
    its billing; anybody else, the ones they paid. The super admin sees all of them. Without companies, who may see the
    payments (payment.get_all) sees all, and each person theirs.
*/

const COMMON: DatasetField[] = [
    {
        name: "status", label: "Status", type: "choice", column: "status",
        choices: [
            { value: "pending", label: "Pending" }, { value: "requires_action", label: "Waiting for the customer" }, { value: "succeeded", label: "Paid" },
            { value: "failed", label: "Failed" }, { value: "canceled", label: "Canceled" }, { value: "partially_refunded", label: "Partly refunded" },
            { value: "refunded", label: "Refunded" },
        ],
    },
    { name: "amount", label: "Amount", type: "money", column: "amount", currency: "currency" },
    { name: "refunded", label: "Refunded", type: "money", column: "amount_refunded", currency: "currency" },
    { name: "discount", label: "Discount", type: "money", column: "discount_amount", currency: "currency" },
    {
        name: "purpose", label: "For", type: "choice", column: "purpose",
        choices: [{ value: "subscription", label: "A plan" }, { value: "renewal", label: "A renewal" }, { value: "one_time", label: "A single payment" }],
    },
    { name: "plan", label: "Plan", type: "choice", column: "plan_code", choices: planChoices },
    { name: "person", label: "Paid by", type: "text", of: "user", columns: ["first_name", "last_name"], identity: true },
    { name: "reference", label: "Reference", type: "text", column: "reference" },
    { name: "created", label: "Date", type: "date", column: "created_date" },
    { name: "paid", label: "Paid on", type: "date", column: "succeeded_at" },
];

export const PAYMENT_DATASETS: DatasetDefinition[] = [
    {
        name: "payments", entity: Payment, scope: "company", own: { column: "user_id" },
        permission: () => (isMultiTenant() ? "organization.billing" : "payment.get_all"),
        label: "Payments", description: "Every payment for a plan or a purchase here, whatever its state (paid, pending, failed, refunded)", date: "created",
        relations: [{ name: "user", entity: User, on: "user_id" }],
        fields: COMMON,
    },
    {
        name: "payments_all", entity: Payment, scope: "platform", when: isMultiTenant,
        label: "Payments of every company", description: "The payments of the whole platform: the company, the amount, the state and the provider", date: "created",
        relations: [{ name: "user", entity: User, on: "user_id" }, { name: "company", entity: Organization, on: "organization_id" }],
        fields: [
            { name: "company", label: "Company", type: "text", of: "company", column: "name", identity: true },
            ...COMMON,
            { name: "provider", label: "Provider", type: "text", column: "provider" },
        ],
    },
];
