# 0030. Agencies: the access of the team is resolved on entry and never copied, and there is one level only

**Status:** accepted

## Context

An agency serves many clients and gives each one a workspace. Its team must work in the workspaces of its clients, the clients' own people must not see the agency, and the agency must be able to hand a workspace over. The first idea of every team is to **copy** the agency's people into each workspace as members. It is simple to read and wrong in four ways: removing a person from the agency leaves a row behind in every workspace, a client admin can edit or remove an agency person (and see them), the member count of a client grows with strangers, and a rule change has to rewrite thousands of rows.

## Decision

- **Membership is resolved, not materialized.** When a person enters a workspace the backend works the role out from three facts: an active member of the agency with role R, a rule R to W, and a scope (`all`, or `assigned` with an assignment per person and workspace) that reaches the workspace. Nothing is written to `organization_members`. A direct membership, if there is one, wins.
- **Revocation is immediate.** Every change that can take access away (removing or changing the person in the agency, a rule, an assignment, a transfer, a suspension or closing of the agency) ends the sessions of the affected people inside the workspaces in the same operation, so their token answers `401` at once.
- **The agency stays out of the client's data.** The agency's people have no direct rows in a workspace (adding one is `404`, accepting an invitation is `409 agency_member`, an old row is hidden and cannot be changed). The client's people never see the agency, other clients or agency members on any route; the agency routes answer `404` inside a workspace.
- **One level.** A workspace has no children and an agency is never a child. It makes the resolution a single join and the isolation easy to prove. Nested agencies are a different product.
- **A rule never gives owner and cannot escalate.** The source role is below the author's level, the target role is one a company may give (`is_org_assignable`), strictly below the author and holds no permission the author lacks; scope `all` needs the permission with scope `all`.
- **A workspace is a tenant of its own and starts empty.** No members, no owner: the agency owner enters through a rule like anybody else. The agency "owns" it through `created_by` and `parent_id`.
- **Transfer is two steps and written.** The agency owner confirms with the exact name and names a person of the client as the new owner (audited, nothing deleted); from then on the agency has no access until the client decides: it stays as a collaborator with a lower role, or leaves (`parent_id` becomes `null`). The decision is the client's, because it is the owner now.
- **The billing mode is fixed per workspace.** `billing_mode` is stored at creation, so changing `TENANCY.SUB_ACCOUNT_BILLING` only applies to what comes next. With `parent` the limits are per workspace and the plan limit `client_workspaces` is opt-in (absent means 0), so an agency plan must say how many it covers.
- **The brand is resolved when read.** A workspace never copies the agency's logo key (a copied key would break when the agency replaces its logo, and the old file is deleted); its own logo wins.

- **Hardening after the security review.** A person of the agency never enters through a direct row while the agency owns the workspace (it is ignored and the transfer removes it; after the transfer every direct row is the client's, so the agency cannot hide the owner of its client); the collaborator role limits the **level and the permissions**; the refresh resolves the access again (and updates the agency that let the session in), so revocation does not depend only on ending sessions; the login never enters a workspace through the agency; the switch reads the access in the transaction with every read locking, in a fixed order (company, agency, memberships, rules, assignments, then the session it replaces); sessions carry the agency that let them in (the column and its index are migrations of the auth module); the authors who are of the agency show as null to the client; the plan limit applies in both billing modes (config cap without billing) and an agency-owned workspace has no free trial.
- **The transfer goes to a member.** The new owner must already be an active, direct member of the workspace (invited and accepted), named by `email` or `user_id`. A person who is not a member and an email without an account get the same `400 not_a_member`, so the answer never says which accounts exist. Handing a company to someone who accepted nothing, by an id the agency has no way to know, is not what GitHub or Atlassian do. The new owner also counts against `TENANCY.MAX_OWNED_ORGANIZATIONS`, in this transfer and in `transfer_ownership`, so the limit holds every way a company gets an owner.
## Alternatives considered

- **Copy the agency's people as members of each workspace.** The four problems above; the leak to the client is the worst one.
- **Copy the memberships but hide them.** Every query that lists, counts or authorizes members would need the exception: one forgotten place is a leak.
- **A shared role "agency" inside the workspace.** It is a membership in disguise, with the same cleanup problem.
- **Several levels (agency of agencies).** It makes the access a recursive search and the billing a tree; there is no customer asking for it yet.
- **The agency keeps access after a transfer.** The new owner would not control their own company.
- **Change the billing mode of the old workspaces when the switch changes.** An agency would see its bill change by editing a configuration file.

## Consequences

- A workspace is cheap to create (no rows to seed) and the agency's team is one set of rules to read.
- Every place that checks the membership of a person goes through the same resolution (`effectiveMembershipIn`); a new route that reads members must use `hiddenAgencyPeopleSql`.
- The agency can see the client's data only while a rule reaches it; after a transfer the client holds the switch.
- The invalidation is by ending sessions, so a person in a workspace sees a `401` and enters again.
