import { EventBus, eventBus } from "tenshi/events/EventBus";
import { PayerChangePayload, TenshiEventMap, TenshiEventName } from "tenshi/events/TenshiEvents";
import { systemContext } from "tenshi/events/EventContext";
import { AuditEntry, recordAudit } from "tenshi/audit/AuditRecorder";
import { isModuleEnabled, moduleRegistry } from "tenshi/modules/ModuleRegistry";

/*
    The audit listens to the events (it is never called by the endpoints):

      entity.created / entity.updated / entity.deleted     published by GenericService
      user.logged_in, user.login_failed, user.logged_out,
      session.revoked, user.registered,
      user.password_changed, user.role_changed, user.profile_updated,
      user.two_factor_enabled / disabled,
      oauth.linked / unlinked                                published by the auth module
      role.created / updated / deleted,
      role.permissions_changed                               published by the roles module
      privacy.*, consent.*                                   published by the privacy module
      config.changed                                         published by the hot reload (one row, plus
                                                             module.enabled / module.disabled for each
                                                             module turned on or off)
      the auditedActions of every module (defineModule)      payment.*, subscription.*...

    Each event becomes one row of audit_logs. The subscribers are "sync": the row is written before
    the request answers, so the audit is complete when the client gets the answer. The security
    events and the declared actions are written even with AUDIT.ENABLED=false (AuditRecorder.ts).
*/

type EntryOf = (event: any) => Omit<AuditEntry, "action" | "context">;

/** What stopped paying when a company changed hands: only when there was something. */
function payerChangeOf(payment: PayerChangePayload | undefined): Record<string, unknown> {
    return {
        ...(payment && payment.cardsRemoved > 0 ? { cards_removed: payment.cardsRemoved } : {}),
        ...(payment?.autoPayStopped ? { auto_pay_stopped: true } : {}),
    };
}

/** How each audited event becomes an audit entry. */
const AUDITED: { [K in TenshiEventName]?: (event: TenshiEventMap[K]) => Omit<AuditEntry, "action" | "context"> } = {
    "entity.created": (event) => ({ entity: event.entity, entityId: event.id, changes: event.changes }),
    "entity.updated": (event) => ({ entity: event.entity, entityId: event.id, changes: event.changes }),
    "entity.deleted": (event) => ({ entity: event.entity, entityId: event.id, changes: { logical: event.logical } }),

    "user.registered": (event) => ({ entity: "User", entityId: event.userId, actorId: event.userId,
                                     changes: { method: event.method, provider: event.provider ?? null } }),
    "user.logged_in": (event) => ({ entity: "User", entityId: event.userId, actorId: event.userId,
                                    changes: { method: event.method, provider: event.provider ?? null, two_factor: event.twoFactor === true } }),
    "user.login_failed": (event) => ({ entity: "User", entityId: event.userId, actorId: event.userId, changes: { reason: event.reason } }),
    "user.logged_out": (event) => ({ entity: "User", entityId: event.userId, actorId: event.userId, changes: { session_id: event.sessionId } }),
    "session.revoked": (event) => ({ entity: "User", entityId: event.userId, changes: { session_id: event.sessionId, reason: event.reason } }),
    "user.password_changed": (event) => ({ entity: "User", entityId: event.userId, actorId: event.userId, changes: { via: event.via } }),
    "user.profile_updated": (event) => ({ entity: "User", entityId: event.userId, actorId: event.userId, changes: { fields: event.fields } }),
    "user.email_change_requested": (event) => ({ entity: "User", entityId: event.userId, actorId: event.userId }),
    "user.email_changed": (event) => ({ entity: "User", entityId: event.userId, actorId: event.userId }),
    "user.email_status_changed": (event) => ({ entity: "User", entityId: event.userId, changes: { from: event.from, to: event.to, via: event.via } }),
    "user.two_factor_enabled": (event) => ({ entity: "User", entityId: event.userId, actorId: event.userId }),
    "user.two_factor_disabled": (event) => ({ entity: "User", entityId: event.userId, actorId: event.userId }),
    "user.role_changed": (event) => ({ entity: "User", entityId: event.userId, changes: { role_code: { from: event.from, to: event.to } } }),
    "oauth.linked": (event) => ({ entity: "User", entityId: event.userId, actorId: event.userId, changes: { provider: event.provider, ...(event.method ? { method: event.method } : {}) } }),
    "oauth.unlinked": (event) => ({ entity: "User", entityId: event.userId, actorId: event.userId, changes: { provider: event.provider } }),

    "role.created": (event) => ({ entity: "Role", entityId: event.roleCode, changes: { level: event.level } }),
    "role.updated": (event) => ({ entity: "Role", entityId: event.roleCode, changes: event.changes }),
    "role.deleted": (event) => ({ entity: "Role", entityId: event.roleCode }),
    "role.permissions_changed": (event) => ({ entity: "Role", entityId: event.roleCode,
                                              changes: { added: event.added, removed: event.removed, changed: event.changed } }),

    "privacy.data_exported": (event) => ({ entity: "User", entityId: event.userId, actorId: event.userId }),
    "privacy.account_deleted": (event) => ({ entity: "User", entityId: event.anonymousId, actorId: event.anonymousId }),

    // Organizations (multi-tenant, A2b)
    "organization.created": (event) => ({ entity: "Organization", entityId: event.organizationId, changes: { name: event.name, owner_id: event.ownerId } }),
    "organization.updated": (event) => ({ entity: "Organization", entityId: event.organizationId, changes: event.via ? { ...event.changes, via: event.via } : event.changes }),
    "organization.domain_verified": (event) => ({ entity: "Organization", entityId: event.organizationId, changes: { domain: event.domain, recovered: event.recovered } }),
    "organization.domain_failed": (event) => ({ entity: "Organization", entityId: event.organizationId, changes: { domain: event.domain, days: event.days } }),
    "organization.suspended": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                           changes: { reason: event.reason, sessions_ended: event.sessionsEnded, billing_paused: event.billingPaused } }),
    "organization.reactivated": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                              changes: { suspended_at: event.suspendedAt, billing_resumed: event.billingResumed, days_given_back: event.daysGivenBack } }),
    "organization.support_started": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                                  changes: { visit_id: event.visitId, mode: event.mode, reason: event.reason, until: event.until } }),
    "organization.support_ended": (event) => ({ entity: "Organization", entityId: event.organizationId, changes: { visit_id: event.visitId } }),
    "organization.closed": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                         changes: { sessions_ended: event.sessionsEnded, credits_lost: event.creditsLost ?? 0, by_job: event.byJob === true } }),
    "organization.closing_scheduled": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                                    changes: { closes_at: event.closesAt, recurring_stopped: event.recurringStopped } }),
    "organization.closing_canceled": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                                   changes: { subscription_resumed: event.subscriptionResumed } }),
    "organization.member_added": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                               changes: { user_id: event.userId, role_code: event.roleCode, via: event.via } }),
    "organization.member_changed": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                                 changes: { user_id: event.userId, ...event.changes, ...(event.via ? { via: event.via } : {}) } }),
    "organization.ownership_transferred": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                                        changes: { from_user_id: event.fromUserId, to_user_id: event.toUserId,
                                                                   previous_owner_role: event.previousOwnerRole, ...payerChangeOf(event.payment) } }),
    "organization.member_removed": (event) => ({ entity: "Organization", entityId: event.organizationId, changes: event.via ? { user_id: event.userId, via: event.via } : { user_id: event.userId } }),
    "organization.invitation_created": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                                     changes: { invitation_id: event.invitationId, role_code: event.roleCode, expires_at: event.expiresAt, send_email: event.sendEmail } }),
    "organization.role_created": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                                changes: { role_code: event.roleCode, level: event.level, based_on: event.basedOn } }),
    "organization.role_updated": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                                changes: { role_code: event.roleCode, changes: event.changes, permissions_added: event.added, permissions_removed: event.removed } }),
    "organization.role_deleted": (event) => ({ entity: "Organization", entityId: event.organizationId, changes: { role_code: event.roleCode } }),
    "organization.role_reset": (event) => ({ entity: "Organization", entityId: event.organizationId, changes: { role_code: event.roleCode } }),
    "organization.invitation_resent": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                                    changes: { invitation_id: event.invitationId, expires_at: event.expiresAt, resend_count: event.resendCount, send_email: event.sendEmail } }),
    "organization.invitation_accepted": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                                      changes: { invitation_id: event.invitationId, user_id: event.userId } }),
    "organization.invitation_revoked": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                                     changes: { invitation_id: event.invitationId, ...(event.via ? { via: event.via } : {}) } }),
    "organization.switched": (event) => ({ entity: "User", entityId: event.userId, actorId: event.userId,
                                           changes: { from: event.from, to: event.to, platform_admin: event.platformAdmin } }),
    "organization.client_created": (event) => ({ entity: "Organization", entityId: event.organizationId, changes: { agency_id: event.agencyId, name: event.name } }),
    "organization.client_entered": (event) => ({ entity: "Organization", entityId: event.organizationId, actorId: event.userId,
                                                 changes: { user_id: event.userId, agency_id: event.agencyId, agency_role: event.agencyRole, role_code: event.roleCode } }),
    "organization.agency_rule_changed": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                                      changes: { action: event.action, agency_role: event.agencyRole, client_role: event.clientRole, scope: event.scope,
                                                                 ...(event.via ? { via: event.via } : {}) } }),
    "organization.client_paused": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                                changes: { agency_id: event.agencyId, via: event.via, sessions_ended: event.sessionsEnded } }),
    "organization.client_resumed": (event) => ({ entity: "Organization", entityId: event.organizationId, changes: { agency_id: event.agencyId, via: event.via } }),
    "organization.client_assignment_changed": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                                            changes: { action: event.action, client_id: event.clientId, user_id: event.userId } }),
    "organization.client_transferred": (event) => ({ entity: "Organization", entityId: event.organizationId, changes: { agency_id: event.agencyId, to_user_id: event.toUserId, ...payerChangeOf(event.payment) } }),
    "organization.agency_access_changed": (event) => ({ entity: "Organization", entityId: event.organizationId,
                                                        changes: { agency_id: event.agencyId, action: event.action, collaborator_role: event.collaboratorRole } }),
    "tenant.bypassed": (event) => ({ entity: "Organization", entityId: event.organizationId, changes: { reason: event.reason } }),
    "consent.granted": (event) => ({ entity: "Consent", entityId: event.userId, actorId: event.userId,
                                     changes: { type: event.type, version: event.version } }),
    "consent.revoked": (event) => ({ entity: "Consent", entityId: event.userId, actorId: event.userId, changes: { type: event.type } }),
    // 2.1x (module payments): the saved payment methods, by their brand and last 4 (never a ref of the provider)
    "payment_method.added": (event) => ({ entity: "PaymentMethod", entityId: event.paymentMethodId,
                                          changes: { owner_id: event.ownerId, provider: event.provider, type: event.type, brand: event.brand, last4: event.last4,
                                                     wallet: event.wallet, role: event.role, via: event.via } }),
    "payment_method.removed": (event) => ({ entity: "PaymentMethod", entityId: event.paymentMethodId,
                                            changes: { owner_id: event.ownerId, provider: event.provider, brand: event.brand, last4: event.last4, role: event.role,
                                                       ...(event.reason ? { reason: event.reason } : {}) } }),
    "payment_method.role_changed": (event) => ({ entity: "PaymentMethod", entityId: event.paymentMethodId,
                                                 changes: { owner_id: event.ownerId, brand: event.brand, last4: event.last4, role: { from: event.from, to: event.to } } }),
    "payment_method.backup_charged": (event) => ({ entity: "Subscription", entityId: event.subscriptionId,
                                                   changes: { owner_id: event.ownerId, provider: event.provider, payment_id: event.paymentId, invoice_id: event.invoiceId,
                                                              principal: event.principal, backup: event.backup, reason: event.reason } }),
};

/**
 * The entry of an event a module declares as audited without a mapping of its own (payment.*,
 * subscription.*, the events of the application): its payload without the context, and the id of
 * what it is about.
 */
export function genericAuditEntry(event: any): Omit<AuditEntry, "action" | "context"> {
    const { context: _context, ...payload } = event ?? {};
    const entityId = payload.paymentId ?? payload.subscriptionId ?? payload.userId ?? payload.id ?? null;
    return { entityId, changes: payload };
}

/** The names of the events the audit writes (its own mappings and the auditedActions of the modules). */
export function auditedEvents(): string[] {
    return [...new Set([...Object.keys(AUDITED), ...moduleRegistry.auditedActions()])].filter(name => name !== "config.changed");
}

/**
 * A reload of the configuration: one row "config.changed" (the names of the keys, never their
 * values) and one row "module.enabled" / "module.disabled" for each module turned on or off.
 */
async function auditConfigChange(event: TenshiEventMap["config.changed"]): Promise<void> {
    const context = systemContext();
    await recordAudit({ action: "config.changed", entity: "Config", entityId: event.file, context,
                        changes: { changed: event.changed, need_restart: event.needRestart } });
    for (const key of event.changed) {
        const name = /^MODULES\.([^.]+)$/.exec(key)?.[1];
        if (name === undefined) continue;
        await recordAudit({ action: isModuleEnabled(name) ? "module.enabled" : "module.disabled", entity: "Module", entityId: name, context });
    }
}

/**
 * Subscribes the audit to [bus]. Safe to call more than once: each subscriber has a fixed name, so
 * a second call replaces the first one instead of writing every row twice.
 */
export function registerAuditSubscribers(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    for (const name of auditedEvents()) {
        const toEntry = ((AUDITED as any)[name] ?? genericAuditEntry) as EntryOf;
        bus.on(name as TenshiEventName, async (event: any) => {
            await recordAudit({ action: name, context: event?.context ?? systemContext(), ...toEntry(event) });
        }, { name: `audit:${name}` });
    }
    bus.on("config.changed", auditConfigChange, { name: "audit:config.changed" });
}
