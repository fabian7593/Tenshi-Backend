# 0024. The platform console: suspend by status, and support visits that are not memberships

**Status:** accepted

## Context

In `multi` mode the platform (the super admin) needs to act on the companies of an app: fix a name, stop a company that does not pay or abuses the service, and look inside it to answer a support ticket. Before 2.1 the platform could only close a company (one way, for good) and could enter any company by "switching" into it, which behaved like a member and was audited only as a switch. Three questions came up: how to stop a company without losing anything, how a person of the platform may look inside without becoming a member, and who decides how much that person may do.

## Decision

- **Suspending is a status, not a flag.** `organizations.status` is `active`, `suspended` or `closed`, with `suspended_at`, `suspended_reason` and `suspended_by`. One column answers every question ("may someone enter?") and the list filters by it (`?status=suspended`). Suspending is reversible and deletes nothing; closing stays the one-way action.
- **Suspending ends the sessions at once and a guard backs it up.** Every session of the company is closed in the same transaction (the existing revocation of tokens does the rest), switching and sign-in skip the company, and the door of the request answers `403 organization_suspended` for a token that slipped through (another process, a token signed in the same second). The status is read at most every five seconds per process and forgotten at once by the process that changes it.
- **Billing pauses with a mark on the subscription (`paused_at`), and the jobs skip marked rows.** Reactivating moves the dates forward by the time paused, so a company never pays for days it could not use. The alternative of editing the dates while suspended would have touched the rows of every job; one nullable column and one `IS NULL` in each query is smaller and easy to read.
- **A support visit is a session with a claim, not a membership.** The token of a visit carries the claim `sup` (mode, visit id, end time) and the role of the owner of the company. No row is added to `organization_members`: no seat is used, the person never appears in the list of members, and no invitation or removal can touch it. The visit has its own table (`organization_support_visits`) that the company can read, so the owner learns who entered, why and when (the name, never the email).
- **What a visit may do is deployment config, never a screen.** `TENANCY.SUPPORT_ACCESS` (`off`, `read`, `write`) and `TENANCY.SUPPORT_SESSION_MINUTES` are read from `tenshi-config.json` or the environment. No route changes them, so a stolen super admin account cannot widen its own access. `read` is the default. In `write` mode a visit may do what the owner does except hand the company over and close it (`organization.transfer`, `organization.close`), and every change is audited with `via: "support"` and the visit id.
- **The permissions are plain permissions of platform scope.** `organization.suspend` and `organization.support_access` are declared in the module and granted to no role, so only the super admin (who has everything) holds them.
- **One open visit per person, and visits end for every reason that makes them wrong:** their time, the person ending them, switching company, and the company being suspended or closed.

## Alternatives considered

- **A "suspended" boolean next to `status`.** Two columns that can disagree (`closed` and suspended at once). A single status cannot.
- **Support as a hidden membership.** It reuses every permission check, but it takes a seat, shows up in the list of members, can be removed by the owner, and leaves no trace of why the person was there. A visit with a reason and an end time is what privacy contracts ask for.
- **Let the super admin choose the mode in the request.** The most flexible, and exactly what a stolen account would use. The mode comes from the deployment so that widening it needs access to the servers, not to an account.
- **Pause billing by cancelling and creating the subscription again.** It loses history and the paid period. A mark on the same row keeps both.

## Consequences

- A company can be stopped and restarted without losing data, and the owner is told why (email with the reason).
- The privacy of customers is a deployment decision: `off` for contracts where nobody of the platform may enter, `read` for a public SaaS, `write` for a small trusted team. The decision is in the documentation as a "Which one do I pick?".
- Every request of a suspended company or of a visit passes a check at the door (a primary key lookup, cached for five seconds, only in `multi` mode).
- A subscription that an external provider manages keeps being charged by that provider: Tenshi pauses its own jobs and does not call the provider (closing a company does not either). A project that uses such a provider decides whether to stop the charge there.
- New migrations: `OrganizationConsole` (status, columns and the visits table) and `SubscriptionPause` (`subscriptions.paused_at`).
