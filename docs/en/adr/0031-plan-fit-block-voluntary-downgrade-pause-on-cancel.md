# 0031. Plan fit: block a voluntary downgrade, pause on cancel or expiry

**Status:** accepted

## Context

Two plan limits count what exists now, not a quota of a period: `members` (the seats of a company: active members plus pending invitations) and `client_workspaces` (the client workspaces an agency owns). Until 2.1p they were only checked when something was **added**: inviting the eleventh person on a plan of ten answered `402`. Nothing looked at them when the plan itself **shrank**. A company with ten people that moved to a plan of two kept the ten, and an agency with three workspaces kept the three on a plan of one: the limit said one thing and the product did another, and every later screen ("2 of 2 seats") lied.

A plan shrinks in two very different ways. The owner **chooses** it (a smaller plan, a downgrade scheduled for the end of the period), or it happens **without a choice** (a cancel, an expiry, a renewal that failed for good, the platform changing the plan). The answer cannot be the same: the first can wait for the owner, the second cannot.

## Decision

- **A voluntary move to a plan that does not fit is refused.** `POST /me/subscription`, `POST /me/subscription/change` and a downgrade scheduled for the end of the period answer `409 plan_over_limit` with `data.over` (`[{ metric, limit, used, members?, invitations? }]`). The owner adjusts first, and `GET /me/subscription/fit?plan_code=` and the quote (`over`) tell the screen before the click. The same counter answers all three.
- **A shrink without a choice is never refused, and what does not fit is paused, never deleted.** One central run (`reconcilePlanFit`, idempotent, after every subscription event) cuts in a fixed order: the pending invitations (newest first), then the members (the last who joined first, never an owner: `suspended_reason: "plan_limit"`), then the client workspaces of an agency (newest first: `paused_reason: "plan_limit"`; nobody enters, they do not count, their data stays).
- **What the plan paused comes back by itself; what a person paused does not.** When the plan grows, the run brings back what it paused (the last paused first, as many as fit). A suspension or a pause made by a person (`suspended_reason: null`, `paused_reason: "manual"`) only comes back by hand.
- **The owner can choose what stays.** Suspend or remove people, cancel invitations, pause one workspace and resume another (`POST /organization/clients/:id/pause|resume`), hand a paused workspace over (that resumes it) or close it. The run only touches what is still over.
- **Cancelling is never blocked.** The cancel goes through first; the fit is applied after it.
- **The people are told.** The payers get `PLAN_FIT_PAUSED` (what was paused and how to bring it back) and each suspended member `PLAN_FIT_MEMBER_PAUSED`, in their language, in the app and by email, after the commit.
- **Billing stays independent.** The module that owns the rows registers how to count them (`registerPlanFit`); the run lives in the module organizations and listens to the subscription events, so billing never imports it.

This is the standard: Vercel and Atlassian ask you to adjust before a smaller plan; Buffer lets you choose which channels stay and Zapier turns off what goes over the limit, and none of them deletes.

## Alternatives considered

- **Delete what is over.** Simple, and unforgivable: an expired card would erase the work of a customer, and the plan that comes back a day later cannot bring it back.
- **Read only.** Every module would need a second mode ("you may see but not write"), each new route would have to remember it, and the people over the limit would keep holding the seats. It is a much larger surface for the same goal.
- **Block the cancel until the customer cleans up.** A dark pattern that several countries forbid, and the customer leaves angrier. A cancel must always go through.
- **Let the plan shrink and do nothing.** What we had: the limit and the product disagree, and every screen that shows the seats lies.
- **Pause at random or by name.** The newest first is predictable and protects what the company built first; the oldest owner is never touched, so the company always has someone who can fix it.

## Consequences

- The new columns `organizations.paused_at`, `organizations.paused_reason`, `organization_members.suspended_reason` and `organization_members.suspended_at` (migration `PlanFitPause`, nothing existing changes).
- Every place that decides who may enter a company reads the pause (`effectiveMembershipIn`, the switch, the login); a session inside a workspace that is paused ends (`401 workspace_paused` on refresh) and switching into one answers `409 workspace_paused`.
- A move that the owner chose and that does not fit costs one more step (adjust, then move); the screen of plans should call `fit` first.
- The run is idempotent and can be called again at any time (a job, a support action) with the same result.
- A paused workspace still exists: it can be handed over, closed by its agency or resumed when there is room; its data is kept as long as the company exists.
