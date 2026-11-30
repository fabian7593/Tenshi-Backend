/*
    Public barrel of the audit trail: record an entry, subscribe the audited events and list them.
*/
// The audit trail (table audit_logs): what is written, when, and for how long
export { recordAudit, auditRowOf } from "tenshi/audit/AuditRecorder";
export type { AuditEntry } from "tenshi/audit/AuditRecorder";
export { registerAuditSubscribers, auditedEvents } from "tenshi/audit/AuditSubscribers";
export { purgeOldAuditLogs } from "tenshi/audit/AuditRetention";
