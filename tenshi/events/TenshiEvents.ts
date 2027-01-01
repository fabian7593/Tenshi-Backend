/*
    The events of Tenshi and what each one carries (the "payload").

    An event says that something already happened ("user.registered"), so other parts of the app can
    react without the endpoint calling them: the notification module sends a welcome, the audit module
    writes a row... The endpoint only publishes; it does not know who listens.

    Applications add their own events with TypeScript declaration merging, in any file of the app:

        declare module "tenshi/events/TenshiEvents" {
            interface TenshiEventMap {
                "order.paid": { orderId: number; context: EventContext };
            }
        }

    Rules for payloads: ids and small facts only. Never passwords, tokens, secrets or whole entities
    (subscribers may log or store what they receive).
*/

/** Who did something and from where. Filled from the request; all null outside a request (jobs). */
export interface EventContext {
    /** The user of the JWT (null: a public route, a job, or the system) */
    actorId: string | null;
    actorRole: string | null;
    ipAddress: string | null;
    /** The X-Request-Id of the request (see RequestIdMiddleware), to join logs of one request */
    requestId: string | null;
    /** Multi-tenant: the active organization of the request (only set when there is one) */
    organizationId?: string | null;
    /** The id of the API key the request used (never its value), when there is a request */
    apiKeyId?: string | null;
    /** A support visit of the platform super admin (multi-tenant): the request is a change made on a visit; the audit says so */
    support?: { visitId: string; mode: "read" | "write" } | null;
}

/** How a user got into the app. */
export type LoginMethod = "password" | "oauth";

/** Why a login was refused (never says more to the client than "incorrect credentials"). */
export type LoginFailureReason = "unknown_account" | "wrong_password" | "account_locked" | "wrong_two_factor_code"
    // The password was right but the account cannot log in (said only to its owner)
    | "account_not_confirmed" | "account_suspended" | "too_many_sessions";

export interface TenshiEventMap {
    // Authentication
    "user.registered": { userId: string; email: string; method: "password" | "oauth"; provider?: string; context: EventContext };
    "user.logged_in": { userId: string; method: LoginMethod; provider?: string; twoFactor?: boolean; context: EventContext };
    "user.login_failed": { userId: string | null; reason: LoginFailureReason; context: EventContext };
    // via: "reset" = the forgot password link, "profile" = an edit of the account, "change" = POST /me/password
    "user.password_changed": { userId: string; via: "reset" | "profile" | "change"; context: EventContext };
    // The user edited its own profile (PUT /me/profile): only the names of the fields, never their values
    "user.profile_updated": { userId: string; fields: string[]; context: EventContext };
    // POST /me/email asked for a new address (nothing of the addresses is in the event) and its link was opened
    "user.email_change_requested": { userId: string; context: EventContext };
    "user.email_changed": { userId: string; context: EventContext };
    // The delivery state of the emails of the account changed (unsubscribe, a bounce or a complaint of the provider, the switch of the profile)
    "user.email_status_changed": { userId: string; from: string; to: string; via: "webhook" | "unsubscribe" | "profile" | "resubscribe" | "consent"; context: EventContext };
    "user.two_factor_enabled": { userId: string; context: EventContext };
    "user.two_factor_disabled": { userId: string; context: EventContext };
    "user.role_changed": { userId: string; from: string | null; to: string; context: EventContext };
    "oauth.linked": { userId: string; provider: string; /** how: "signup" (a new account), "email" (an existing account with the same verified email), "link" (the user confirmed it) */ method?: "signup" | "email" | "link"; context: EventContext };
    "oauth.unlinked": { userId: string; provider: string; context: EventContext };

    // Sessions: a logout ends the session of the token; a revocation ends one (sessionId) or
    // every session (sessionId null) of the user
    "user.logged_out": { userId: string; sessionId: string | null; context: EventContext };
    "session.revoked": { userId: string; sessionId: string | null; reason: string; context: EventContext };

    // Roles and permissions in the database
    "role.created": { roleCode: string; level: number; context: EventContext };
    "role.updated": { roleCode: string; changes: Record<string, { from: unknown; to: unknown }>; context: EventContext };
    "role.deleted": { roleCode: string; context: EventContext };
    "role.permissions_changed": { roleCode: string; added: string[]; removed: string[]; changed: string[]; context: EventContext };

    // Organizations (multi-tenant, A2b): every one is a security event (always audited)
    "organization.created": { organizationId: string; name: string; ownerId: string; context: EventContext };
    /**
     * [via] "platform": the super admin changed a company that was not its active one (the console); "domain_proved_by_another" (2.1q): the
     * company had written a custom domain it never proved (or lost its record) and another one proved it
     */
    "organization.updated": { organizationId: string; changes: Record<string, { from: unknown; to: unknown }>; via?: "platform" | "domain_proved_by_another"; context: EventContext };
    // 2.1q: the custom domain of a company was proved ([recovered]: it had stopped working), or stopped working after [days] days in a row
    // without its TXT record. [applied]: the switch and the plan let it open the app now (the notices only say something then)
    "organization.domain_verified": { organizationId: string; domain: string; recovered: boolean; applied: boolean; context: EventContext };
    "organization.domain_failed": { organizationId: string; domain: string; days: number; applied: boolean; context: EventContext };
    /** The console suspended the company: [billingPaused] says whether a running subscription was paused */
    "organization.suspended": { organizationId: string; reason: string; sessionsEnded: number; billingPaused: boolean; context: EventContext };
    /** The console reactivated the company: [billingResumed] and [daysGivenBack] say what billing got back */
    "organization.reactivated": { organizationId: string; suspendedAt: string | null; billingResumed: boolean; daysGivenBack: number; context: EventContext };
    /** The super admin entered a company as support (a visit with a reason, [mode] read or write, ending at [until]) */
    "organization.support_started": { organizationId: string; visitId: string; mode: "read" | "write"; reason: string; until: string; context: EventContext };
    /** A support visit ended: by hand, by a new visit, by switching company, or because the company was suspended or closed */
    "organization.support_ended": { organizationId: string; visitId: string; context: EventContext };
    // creditsLost: the credits left that were lost; byJob: the scheduled closing of the last paid day (not a request)
    "organization.closed": { organizationId: string; sessionsEnded: number; creditsLost?: number; byJob?: boolean; context: EventContext };
    // The closing waits for the last paid day (closesAt); the charges stop now (recurringStopped)
    "organization.closing_scheduled": { organizationId: string; closesAt: string; recurringStopped: boolean; context: EventContext };
    "organization.closing_canceled": { organizationId: string; subscriptionResumed: boolean; context: EventContext };
    "organization.member_added": { organizationId: string; userId: string; roleCode: string; via: "creator" | "direct" | "invitation" | "migration"; context: EventContext };
    // [payment]: what stopped paying with the person who left (see tenshi/payments/PayerChange.ts)
    "organization.ownership_transferred": { organizationId: string; fromUserId: string; toUserId: string; previousOwnerRole: string; payment: PayerChangePayload; context: EventContext };
    // [via] "plan_limit" (2.1p): the plan of the company shrank (the member was suspended) or grew (it came back), not a person
    "organization.member_changed": { organizationId: string; userId: string; changes: Record<string, { from: unknown; to: unknown }>; via?: "plan_limit"; context: EventContext };
    "organization.member_removed": { organizationId: string; userId: string; via?: "leave" | "agency_transfer"; context: EventContext };
    "organization.invitation_created": { organizationId: string; invitationId: number; roleCode: string; expiresAt: string; sendEmail?: boolean; context: EventContext };
    // A new token (the old link stops working) and a new period; resendCount counts the times it was sent again
    "organization.invitation_resent": { organizationId: string; invitationId: number; expiresAt: string; resendCount: number; sendEmail: boolean; context: EventContext };
    // Roles per company: a role of the company created (own or the copy of a template), changed, deleted, or a copy reset to its template
    "organization.role_created": { organizationId: string; roleCode: string; level: number; basedOn: string | null; context: EventContext };
    "organization.role_updated": { organizationId: string; roleCode: string; changes: Record<string, { from: unknown; to: unknown }>; added: string[]; removed: string[]; context: EventContext };
    "organization.role_deleted": { organizationId: string; roleCode: string; context: EventContext };
    "organization.role_reset": { organizationId: string; roleCode: string; context: EventContext };
    "organization.invitation_accepted": { organizationId: string; invitationId: number; userId: string; context: EventContext };
    // [via] "plan_limit" (2.1p): canceled because the plan of the company shrank
    "organization.invitation_revoked": { organizationId: string; invitationId: number; via?: "plan_limit"; context: EventContext };
    // 2.1l.2, the agency shape: a client workspace made by an agency; a person of the agency entered one (through a rule); a rule or an assignment changed
    "organization.client_created": { organizationId: string; agencyId: string; name: string; context: EventContext };
    "organization.client_entered": { organizationId: string; userId: string; agencyId: string; agencyRole: string; roleCode: string; context: EventContext };
    // [via] "system_default" (2.1p): the rule of the owner role the system made with the first workspace (TENANCY.AGENCY_OWNER_ACCESS "all")
    "organization.agency_rule_changed": { organizationId: string; agencyRole: string; clientRole: string | null; scope: string | null; action: "set" | "removed"; via?: "system_default"; context: EventContext };
    // 2.1p: a client workspace paused (nobody enters it, it does not count against client_workspaces, its data stays) or resumed; [via]
    // "plan_limit": the plan of the agency shrank or grew; "manual": a person of the agency chose it
    "organization.client_paused": { organizationId: string; agencyId: string; via: "plan_limit" | "manual"; sessionsEnded: number; context: EventContext };
    "organization.client_resumed": { organizationId: string; agencyId: string; via: "plan_limit" | "manual"; context: EventContext };
    // 2.1p: the plan of [organizationId] (paid by [payerUserId]) shrank and what did not fit was paused: the notices tell the people who pay
    // and each member suspended (in [organizationId] or in a client workspace the agency pays for)
    "organization.plan_fit_enforced": { organizationId: string; payerUserId: string | null; planCode: string | null; invitationsCanceled: number;
                                         workspacesPaused: number; suspended: Array<{ userId: string; organizationId: string; organizationName: string }>; context: EventContext };
    "organization.client_assignment_changed": { organizationId: string; clientId: string; userId: string; action: "assigned" | "unassigned"; context: EventContext };
    // The agency handed a workspace over to [toUserId]; later the client decides if the agency stays ("kept", with [collaboratorRole]) or leaves ("left")
    "organization.client_transferred": { organizationId: string; agencyId: string; toUserId: string; payment: PayerChangePayload; context: EventContext };
    "organization.agency_access_changed": { organizationId: string; agencyId: string; action: "kept" | "changed" | "left"; collaboratorRole: string | null; context: EventContext };
    "organization.switched": { userId: string; from: string | null; to: string | null; platformAdmin: boolean; context: EventContext };
    // The filter of the organizations was skipped on purpose (withoutTenant), inside a request
    "tenant.bypassed": { reason: string; organizationId: string | null; context: EventContext };

    // Generic changes made through GenericController / GenericService
    "entity.created": { entity: string; id: string | number | null; changes: Record<string, unknown>; context: EventContext };
    "entity.updated": { entity: string; id: string | number | null; changes: Record<string, { from: unknown; to: unknown }>; context: EventContext };
    "entity.deleted": { entity: string; id: string | number | null; logical: boolean; context: EventContext };

    // Privacy
    "privacy.data_exported": { userId: string; context: EventContext };
    "privacy.account_deleted": { userId: string; anonymousId: string; context: EventContext };
    "consent.granted": { userId: string; type: string; version: string; context: EventContext };
    "consent.revoked": { userId: string; type: string; context: EventContext };

    // The configuration file was changed while the server runs (ConfigManager.reload)
    "config.changed": { file: string; changed: string[]; needRestart: string[] };

    // Payments (tenshi/payments): amounts in minor units. Offered as outgoing webhooks (WEBHOOKS.EVENTS)
    "payment.succeeded": PaymentEventPayload;
    "payment.failed": PaymentEventPayload & { reason: string | null };
    // 3.1.27: the customer sent the receipt of a transfer: a person of the platform has to approve or reject it. [first]: the first one of
    // this payment (another photo of the same receipt is seen in the same page, it is not told again)
    "payment.proof_uploaded": PaymentEventPayload & { proofId: number; first: boolean };
    // 3.1.27: money came in, or went back, in a way no rule can settle: a person of the platform has to look at it (they get a notice)
    "payment.needs_attention": PaymentAttentionPayload;
    "payment.refunded": PaymentEventPayload & { refundId: number; refundedAmount: number; full: boolean };

    // Subscriptions (tenshi/billing)
    "subscription.activated": SubscriptionEventPayload;
    // 2.1p.2: fromTrial is true when this renewal is the first paid period of a free trial (the trial was converted)
    "subscription.renewed": SubscriptionEventPayload & { fromTrial?: boolean };
    "subscription.past_due": SubscriptionEventPayload;
    "subscription.canceled": SubscriptionEventPayload & { atPeriodEnd: boolean; reason?: CancelReason; comment?: string };
    "subscription.expired": SubscriptionEventPayload;
    // B2: the scheduled cancel was undone while the period was not over (cancel_at_period_end is false again).
    // 2.1p.2: closingCanceled is true when it was undone because the closing of the organization was canceled (that notice already says so)
    // 2.1v.2: paidByHand is true when nobody charges the next period by itself (no card, or its provider cannot renew it any more) and there is something to pay
    "subscription.resumed": SubscriptionEventPayload & { closingCanceled?: boolean; paidByHand?: boolean };
    // The scheduled downgrade was undone before the period ended (scheduled_price_id is null again; the plan stays as it is)
    // An admin changed the plan, the end of the period or the cancel at the period end by hand (the names of the fields, not their values)
    "subscription.updated": SubscriptionEventPayload & { fields: string[] };
    // Phase 2.1n: what Tenshi did at the provider that renews a subscription by itself: paused it (the company was suspended), resumed it
    // (the next charge moved to nextBillingAt when the provider can) or ended it there (it cannot move its date: Tenshi renews by hand)
    "subscription.provider_changed": SubscriptionEventPayload & { provider: string; action: "paused" | "resumed" | "ended"; providerSubscriptionId: string; nextBillingAt: string | null };
    "subscription.change_canceled":SubscriptionEventPayload & { changeId: number; fromPriceId: number | null; toPriceId: number; fromQuantity?: number | null; toQuantity?: number | null };

    // A change of plan (upgrade now, downgrade scheduled or applied), the notice before a prepaid
    // subscription ends, and one event per period that starts (gives the credits on it)
    // 2.1p.2: fromSchedule is true when a downgrade scheduled before took effect at its date (its notice went when it was scheduled)
    // 2.1r: fromQuantity and toQuantity are the seats before and after (a change of seats keeps the price: fromPriceId is toPriceId)
    "subscription.changed": SubscriptionEventPayload & { changeId: number; fromPriceId: number | null; toPriceId: number; fromQuantity?: number | null; toQuantity?: number | null; kind: string;
                                                          status: string; credit: number; charge: number; effectiveAt: string; fromSchedule?: boolean };
    "subscription.expiring": SubscriptionEventPayload & { expiresAt: string };
    // B9: a renewal charge failed (the first one or a retry): when the next retry is (null = none left) and when it expires
    "subscription.renewal_failed": SubscriptionEventPayload & { attempt: number; nextRetryAt: string | null; graceEndsAt: string; canRetry: boolean;
                                                                 /** false = nobody charges this subscription (the customer pays by hand): the period ended without a payment */
                                                                 chargedByItself: boolean };
    // The customer pays each period by hand: dueAt is the end of the period, amount what it costs now (coupon and credit applied; 0: there is nothing
    // to pay and it renews by itself), reminder the last-day one
    "subscription.renewal_due": SubscriptionEventPayload & { dueAt: string; amount: number; currency: string; reminder: boolean };
    // 3.1.27: a long period (6 months or more) that is charged by itself ends at renewsAt (published once per period, PLANS.AUTO_RENEWAL_NOTICE_DAYS
    // before): what will be charged, and the card when it is known
    "subscription.renewing_soon": SubscriptionEventPayload & { renewsAt: string; amount: number; currency: string; card: { brand: string | null; last4: string | null } | null };
    // B9: the free trial ends at trialEndsAt (published once, PLANS.TRIAL_NOTICE_DAYS before)
    /** cardMode: how the trial asks for the card (PLANS.TRIAL_PAYMENT_METHOD when it started); in "start", what will be charged and to which card. chargeAmount 0: a coupon or a credit covers the first period, in both modes. */
    "subscription.trial_ending": SubscriptionEventPayload & {
        trialEndsAt: string; cardMode: "end" | "start"; chargeAmount: number | null; currency: string | null; card: { brand: string | null; last4: string | null } | null;
    };
    "billing.period_started": BillingPeriodEventPayload;
    "coupon.redeemed": { couponId: number; code: string; redemptionId: number; ownerId: string; userId: string;
                         organizationId: string | null; context: EventContext };
    // 2.1x: the saved payment methods of an owner (audited; never a ref of the provider nor a card number: the brand and the last 4)
    "payment_method.added": PaymentMethodEventPayload & { via: "setup" | "checkout" };
    // [reason] "owner_changed": the company changed hands and the card was of who left, not a person who took it out
    "payment_method.removed": PaymentMethodEventPayload & { reason?: "owner_changed" };
    "payment_method.role_changed": PaymentMethodEventPayload & { from: "principal" | "backup" | null; to: "principal" | "backup" | null };
    // A renewal the principal could not pay was paid by the backup (Tilopay and the fake one: in the same try; Stripe: its open invoice)
    "payment_method.backup_charged": {
        ownerId: string; organizationId: string | null; userId: string; provider: string; subscriptionId: number | null; paymentId: number | null;
        invoiceId: string | null; planCode: string | null; amount: number | null; currency: string | null;
        principal: { brand: string | null; last4: string | null } | null; backup: { brand: string | null; last4: string | null };
        reason: string | null; context: EventContext;
    };
    // The billing details of an owner changed (audited: the names of the fields, never their values)
    "billing_details.updated": { ownerId: string; organizationId: string | null; userId: string; fields: string[]; context: EventContext };
    // A receipt was issued for a succeeded payment (published after the commit; it e-mails the PDF when PAYMENTS.RECEIPTS.EMAIL is true)
    "receipt.issued": { receiptId: number; number: string; paymentId: number; ownerId: string; organizationId: string | null; userId: string;
                        total: number; currency: string; language: string; context: EventContext };
    "coupon.created": CouponEventPayload;
    "coupon.updated": CouponEventPayload;
    "coupon.archived": CouponEventPayload;
    "coupon.deleted": CouponEventPayload;

    // The catalog of plans (admin routes /plan and /plan_price; always audited)
    "plan.created": PlanCatalogEventPayload;
    "plan.updated": PlanCatalogEventPayload;
    "plan.archived": PlanCatalogEventPayload;
    "plan.deleted": PlanCatalogEventPayload;
    "plan_price.created": PlanCatalogEventPayload;
    "plan_price.updated": PlanCatalogEventPayload;
    "plan_price.archived": PlanCatalogEventPayload;
    "plan_price.deleted": PlanCatalogEventPayload;

    // The AI credits. The admin of the packs and the rates, and the adjustments of a wallet by
    // an admin (always audited). The other movements are rows of the ledger (credit_ledger) itself
    "credit_pack.created": CreditCatalogEventPayload;
    "credit_pack.updated": CreditCatalogEventPayload;
    "credit_pack.deleted": CreditCatalogEventPayload;
    "ai_credit_rate.created": CreditCatalogEventPayload;
    "ai_credit_rate.updated": CreditCatalogEventPayload;
    "ai_credit_rate.deleted": CreditCatalogEventPayload;
    // 2.1p.2: the platform changed the price, the name or whether an action of spendCredits is active (id = the row, changes has its code)
    "credit_action_price.updated": CreditCatalogEventPayload;
    "credits.adjusted": { id: number; walletId: number; owner: { type: string; id: string }; amount: number; reason: string; context: EventContext };

    // The runs of agents. What a user does with a run is always audited (started, continued,
    // closed, canceled); the system ends (paused, completed, failed) are events for subscribers
    "ai_run.started": AgentRunEventPayload;
    "ai_run.continued": AgentRunEventPayload & { decision: string };
    "ai_run.closed": AgentRunEventPayload;
    "ai_run.canceled": AgentRunEventPayload;
    "ai_run.paused": AgentRunEventPayload & { reason: string };
    "ai_run.completed": AgentRunEventPayload & { partial: boolean };
    "ai_run.failed": AgentRunEventPayload & { error: string; code: string };
    // 3.1.2: a model was blocked to keep the margin (each process tells it once; the super admins get a notice)
    "ai.model_blocked": AiModelBlockedPayload;
    // 3.1.27: a provider of AI refused the key of the platform, or says it has no money left there (each process tells it once a day)
    "ai.provider_refused": { provider: string; reason: "key" | "balance"; status: number; context: EventContext };
    // 3.1.3: an automatic payment of AI credits (top-up or overage) failed and paused (its payer gets a notice)
    "credits.auto_pay_failed": AutoPayFailedPayload;
    // 3.1.5: a monthly cap of the credits refused a call (the person is told; the cap of the wallet also tells who pays)
    "credits.cap_reached": CreditCapReachedPayload;
    // 3.2.3: somebody shared a conversation of the AI with chosen people (only the ones added now; never for "the whole organization")
    "ai.conversation_shared": { conversationId: string; title: string; organizationId: string; ownerId: string; people: string[]; context: EventContext };
    // 3.1.27: a wallet had not enough credits for a call (once, until credits come in again); and credits it bought expire soon (once per lot)
    "credits.exhausted": CreditsExhaustedPayload;
    // Most of the credits of a wallet are used (CREDITS.LOW_NOTICE_PERCENT; once, until there are enough again)
    "credits.low": { walletId: number; ownerType: string; ownerId: string; organizationId: string | null; available: number; total: number; usedPercent: number;
                     context: EventContext };
    "credits.expiring": { walletId: number; ownerType: string; ownerId: string; organizationId: string | null; credits: number; /** The first date of them */ expiresAt: string;
                          context: EventContext };

    // Phase 4, events offered as outgoing webhooks (WEBHOOKS.EVENTS; their catalog: tenshi/webhooks/WebhookCatalog.ts). Ids and small facts only
    "import.finished": ImportEndedPayload;
    "import.failed": ImportEndedPayload;
    // A run of agents waits for a person to approve what it wants to do; a run ended (completed, failed, closed or canceled)
    "ai_run.waiting_approval": { runId: string; name: string; userId: string | null; organizationId: string | null; context: EventContext };
    "ai_run.finished": { runId: string; name: string; userId: string | null; organizationId: string | null; status: "completed" | "failed" | "closed" | "canceled";
                         partial: boolean; context: EventContext };
    // One time of a schedule ended: ready (or waiting for an approval of the person), or it could not run
    "schedule.finished": { scheduleId: number; runId: string; kind: string; userId: string; organizationId: string | null; status: string; context: EventContext };
    "schedule.failed": { scheduleId: number; runId: string; kind: string; userId: string; organizationId: string | null; reason: string; turnedOff: boolean; context: EventContext };
    /** Spec 130 (5.10): a visitor of the chat for the customers left an email to be written to (module customer_chat). Never the email nor the text. */
    "customer_chat.message_left": { conversationId: string; organizationId: string | null; /** Single mode: the account whose chat it is (its webhooks get it) */ userId: string | null;
                                    context: EventContext };
    /** 2.2: somebody left their email on the landing page (module leads). Never the email nor the text: read the row to send it to a CRM. */
    "lead.created": { leadId: number; kind: "demo" | "waitlist"; context: EventContext };
    // A webhook destination paused by itself after WEBHOOKS.PAUSE_AFTER_FAILURES failed deliveries in a row (internal: its admins are told)
    "webhook.endpoint_paused": { endpointId: number; userId: string; organizationId: string | null; failures: number; context: EventContext };
}

/** An import of a file ended (module uploads): how many rows, never their content. */
export interface ImportEndedPayload {
    importId: number;
    importer: string;
    userId: string;
    organizationId: string | null;
    processedRows: number;
    importedRows: number;
    failedRows: number;
    context: EventContext;
}

/** A payment somebody of the platform has to look at, and why (tenshi/billing/TellPlatform.ts). */
export interface PaymentAttentionPayload {
    /** 0: the provider charged something Tenshi has no payment for */
    paymentId: number;
    reference: string;
    provider: string;
    organizationId: string | null;
    /**
     * wrong_amount: it was paid with another amount, nothing was delivered. paid_less: a change of plan counted money that was given back
     * meanwhile. kept_as_credit: what it bought could not be given, its amount is a credit of the customer. no_credit: the same, with no
     * credit it can go to. refund_spent: it was given back after it had paid something else. refund_failed: the customer did not get its refund
     */
    reason: "wrong_amount" | "paid_less" | "kept_as_credit" | "no_credit" | "refund_spent" | "refund_failed";
    context: EventContext;
}

/** A wallet that had not enough credits for a call. */
export interface CreditsExhaustedPayload {
    walletId: number;
    ownerType: string;
    ownerId: string;
    organizationId: string | null;
    /** What was left, and what the call needed */
    available: number;
    needed: number;
    /** Why no automatic payment helps: there is none, the top-up made all its purchases of the month, or the overage reached its limit */
    autoPay: "none" | "top_up_full" | "overage_full";
    /** The purchases a month of the top-up, or the limit of the overage (null with "none") */
    autoPayLimit: number | null;
    context: EventContext;
}

/** A call that would pass a monthly cap of the credits of its owner (told once a month per cap and person, per process). */
export interface CreditCapReachedPayload {
    walletId: number;
    ownerType: string;
    ownerId: string;
    organizationId: string | null;
    /** The person whose call was refused (null: the system) */
    userId: string | null;
    /** The client workspace the call was of, when the wallet is the one of its agency (null: the owner of the wallet) */
    usedBy: string | null;
    /** wallet: the cap of the whole wallet (the company); person: the cap of the person */
    cap: "wallet" | "person";
    /** Where the cap came from: the wallet, the role of the person, or its own exception */
    source: "wallet" | "role" | "user";
    limit: number;
    used: number;
    /** The month of the cap ("2026-12", UTC) */
    month: string;
    /** When it starts again (ISO date) */
    resetsAt: string;
    context: EventContext;
}

/** An automatic payment of a wallet that paused: a charge failed, or there is no card or pack to charge. */
export interface AutoPayFailedPayload {
    autoPayId: number;
    walletId: number;
    ownerType: string;
    ownerId: string;
    organizationId: string | null;
    /** The member who chose it (the payer of its charges) */
    payerId: string;
    mode: "top_up" | "overage";
    /** The credits of the overage not paid yet (> 0: the AI is paused until they are) */
    owed: number;
    reason: string;
    paymentId: number | null;
    context: EventContext;
}

/** A model that cannot be called until its price, its rate or the value of a credit leaves the minimum margin. */
export interface AiModelBlockedPayload {
    provider: string;
    model: string;
    reason: "no_price" | "no_credit_value" | "below_margin";
    /** The margin it has now (null when it cannot be known) */
    marginPercent: number | null;
    context: EventContext;
}

/** What the events of a run of agents carry (ids and the name, never the input nor the output). */
export interface AgentRunEventPayload {
    /** ai_runs.id */
    id: string;
    name: string;
    userId: string | null;
    organizationId: string | null;
    context: EventContext;
}

/** What the admin events of a pack, a rate or the price of an action carry (id = the pack, the rate or the price). */
export interface CreditCatalogEventPayload {
    id: number;
    changes: Record<string, unknown>;
    context: EventContext;
}

/** What the payment events carry (ids and amounts, never card or personal data). */
/** 2.1x. The payload of the events of a saved payment method. */
export interface PaymentMethodEventPayload {
    paymentMethodId: number;
    ownerId: string;
    organizationId: string | null;
    userId: string;
    provider: string;
    type: "card" | "wallet";
    brand: string | null;
    last4: string | null;
    wallet: "apple_pay" | "google_pay" | null;
    role: "principal" | "backup" | null;
    context: EventContext;
}

/** What a company that changed hands stopped charging (the hand-over of its owner, or of an agency). */
export interface PayerChangePayload {
    /** The saved cards of who left that were taken out */
    cardsRemoved: number;
    /** The plan runs until this day (ISO) and nobody pays the next period by itself: the new owner adds a card or pays before; null = nothing to pay */
    payBefore: string | null;
    /** A saved card pays the next period by itself: the new owner may only add theirs. False: they pay it (Stripe, PayPal, a trial with no card) */
    cardRenews: boolean;
    /** The automatic purchase of AI credits was turned off */
    autoPayStopped: boolean;
}

export interface PaymentEventPayload {
    paymentId: number;
    reference: string;
    userId: string;
    amount: number;
    currency: string;
    provider: string;
    flow: string;
    purpose: string;
    planCode: string | null;
    /** Phase 4: the company of the payment (multi-tenant), so its webhooks receive it */
    organizationId?: string | null;
    context: EventContext;
}

/**
 * One period of a subscription started (activated, renewed, or the next period of a prepaid or
 * lifetime one). Published ONCE per period: periodId is unique (table subscription_periods), so a
 * subscriber that gives something per period (: the credits of plan_credits) uses it as its
 * idempotency key. The owner is the user (single mode) or the organization (multi-tenant mode).
 */
export interface BillingPeriodEventPayload {
    periodId: number;
    subscriptionId: number;
    planCode: string;
    priceId: number | null;
    periodStart: string;
    periodEnd: string;
    owner: { type: "user" | "organization"; id: string };
    /** Who subscribed (and pays) */
    userId: string;
    organizationId: string | null;
    context: EventContext;
}

/** What the admin events of a coupon carry. */
export interface CouponEventPayload {
    id: number;
    code: string;
    changes: Record<string, unknown>;
    context: EventContext;
}

/** What the events of the catalog carry (id = the plan or the price that changed). */
export interface PlanCatalogEventPayload {
    id: number;
    planId: number;
    planCode: string;
    /** The fields that changed, or what was created (never secrets) */
    changes: Record<string, unknown>;
    context: EventContext;
}

/** What the subscription events carry. */
export interface SubscriptionEventPayload {
    subscriptionId: number;
    userId: string;
    planCode: string;
    /** The price it is on, and its organization in multi-tenant mode */
    priceId?: number | null;
    organizationId?: string | null;
    status: string;
    periodEnd: string;
    /** "platform": the platform super admin acted on the subscription of a company (the audit says so) */
    via?: "platform";
    /** 2.1p.2: present (true) only when the platform gave the plan: nothing is charged and no notice talks of payments */
    complimentary?: boolean;
    /** 2.1r: the seats of the company, only when its plan has them (a per-seat price, or a gift with seats) */
    quantity?: number;
    context: EventContext;
}

/** Why the owner canceled (POST /me/subscription/cancel); the list is closed, the comment is free text. */
export const CANCEL_REASONS = ["too_expensive", "missing_features", "not_using", "switching", "other"] as const;
export type CancelReason = typeof CANCEL_REASONS[number];

/**
 * Why the PLATFORM ended a subscription (stored in subscriptions.cancel_reason next to what the owner chose; the owner never sends them):
 * the company was closed, an admin canceled it or replaced it by another plan, a payment of another plan replaced it, or the provider
 * (Stripe, PayPal) canceled it.
 */
export const SYSTEM_CANCEL_REASONS = ["organization_closed", "admin", "plan_replaced", "provider_canceled"] as const;
export type SystemCancelReason = typeof SYSTEM_CANCEL_REASONS[number];

/** What subscriptions.cancel_reason can hold. */
export type StoredCancelReason = CancelReason | SystemCancelReason;

export type TenshiEventName = keyof TenshiEventMap;
