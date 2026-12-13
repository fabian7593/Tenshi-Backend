import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { RoleActor, assertCanManageLevel, canManageLevel } from "@TenshiJS/rbac/RoleGuard";
import { PermissionService, getPermissionService } from "@TenshiJS/rbac/PermissionService";
import type { Language } from "@TenshiJS/i18n/Languages";
import { CreditCapScope } from "@TenshiJS/entity/CreditCap";
import { CreditOwner } from "@TenshiJS/credits/CreditOwner";
import { CreditError } from "@TenshiJS/credits/CreditErrors";
import { creditService } from "@TenshiJS/credits/CreditService";
import { CAP_SCOPES, CreditCapService, MAX_CAP_CREDITS, capsEnabled, creditCaps, nextMonthOf, walletCapOf } from "@TenshiJS/credits/CreditCaps";
import { OrganizationRoleService } from "@TenshiJS/builtin/organization/services/OrganizationRoleService";

/*
    3.1.5, the routes of the monthly caps (GET and PUT /me/credits/caps). The caps themselves and how they
    are checked are in tenshi/credits/CreditCaps.ts.

    Who sees what:
      - every person sees its own cap and what it used this month (mine);
      - who manages the billing (multi-tenant: organization.billing) also sees and sets the cap of the
        wallet, the cap of each role and the exceptions of people. As everywhere, only the roles BELOW its
        own level (and the people whose role is below it): a role cannot cap the roles above it, nor itself.
*/

/** PUT /me/credits/caps: one cap; monthly_credits null removes it. */
export interface CapInput {
    scope: CreditCapScope;
    subject: string;
    monthlyCredits: number | null;
}

export interface CapsView {
    enabled: boolean;
    /** The month of the caps ("2026-12", UTC) and when they start again */
    month: string;
    resets_at: string;
    /** The cap of the viewer (its exception, else its role; null = none) and what it used this month */
    mine: { limit: number | null; source: "role" | "user" | null; used: number };
    /** Who manages the billing only (else null): the cap of the whole wallet and what it used */
    wallet: { limit: number | null; used: number } | null;
    /** Who manages the billing of an organization only (else null): the roles below its level and their cap (null = none) */
    roles: Array<{ code: string; name: string; level: number; monthly_credits: number | null }> | null;
    /** The same: the exceptions of people whose role is below its level, and what each one used */
    people: Array<{ user_id: string; name: string; email: string | null; role_code: string | null; monthly_credits: number; used: number }> | null;
}

/** The body of PUT /me/credits/caps, or CreditError "invalid" naming the field. */
export function parseCapBody(body: unknown): CapInput {
    const input = (body ?? {}) as Record<string, unknown>;
    const scope = input.scope;
    if (typeof scope !== "string" || !CAP_SCOPES.includes(scope as CreditCapScope)) {
        throw new CreditError("invalid", `"scope" must be one of: ${CAP_SCOPES.join(", ")}`);
    }
    const subject = typeof input.subject === "string" ? input.subject.trim() : "";
    if (scope !== "wallet" && (subject === "" || subject.length > 100)) {
        throw new CreditError("invalid", `"subject" is required for the scope ${scope} (the code of the role, or the id of the person; up to 100 characters)`);
    }
    const credits = input.monthly_credits;
    if (credits !== null && (typeof credits !== "number" || !Number.isInteger(credits) || credits < 0 || credits > MAX_CAP_CREDITS)) {
        throw new CreditError("invalid", `"monthly_credits" must be a whole number from 0 to ${MAX_CAP_CREDITS} (0 = no credits), or null to remove the cap`);
    }
    return { scope: scope as CreditCapScope, subject: scope === "wallet" ? "" : subject, monthlyCredits: credits as number | null };
}

export class CreditCapAdminService {
    constructor(private readonly caps: CreditCapService = creditCaps(),
                private readonly permissions: PermissionService = getPermissionService(),
                private readonly roles: OrganizationRoleService = new OrganizationRoleService()) {}

    /** GET /me/credits/caps: what [viewer] sees of the caps of the wallet of [owner] ([manage]: it manages the billing). */
    async read(owner: CreditOwner, viewer: RoleActor, manage: boolean, language: Language, now: Date = new Date()): Promise<CapsView> {
        const wallet = await creditService().repository.findWallet(owner);
        const walletId = wallet?.id ?? 0;
        const rows = walletId > 0 ? await this.caps.capsOf(walletId) : [];
        const mine = await this.caps.personOf(owner, walletId, rows, viewer.userId, now);
        const view: CapsView = {
            enabled: capsEnabled(), month: now.toISOString().slice(0, 7), resets_at: nextMonthOf(now).toISOString(),
            mine: { limit: mine.limit, source: mine.source, used: mine.used }, wallet: null, roles: null, people: null,
        };
        if (!manage) return view;
        view.wallet = { limit: walletCapOf(rows), used: await this.caps.usedThisMonth(walletId, null, now) };
        if (owner.type !== "organization") return view;
        const capOfRole = new Map(rows.filter(row => row.scope === "role").map(row => [row.subject, Number(row.monthly_credits)]));
        view.roles = (await this.roles.list(viewer, owner.id, language))
            .filter(role => canManageLevel(viewer, role.level))
            .map(role => ({ code: role.code, name: role.name, level: role.level, monthly_credits: capOfRole.get(role.code) ?? null }));
        view.people = await this.peopleOf(owner.id, walletId, rows.filter(row => row.scope === "user"), viewer, now);
        return view;
    }

    /** PUT /me/credits/caps by [actor] (who manages the billing: the controller checked it). */
    async set(owner: CreditOwner, actor: RoleActor, input: CapInput): Promise<void> {
        if (!capsEnabled()) throw new CreditError("caps_unavailable", "The monthly caps of the credits are turned off on this platform (CREDITS.CAPS.ENABLED)");
        if (input.scope !== "wallet") {
            if (owner.type !== "organization") {
                throw new CreditError("invalid", "The caps of a role or a person are for the credits of an organization: a personal wallet only has the cap of the wallet");
            }
            await this.assertMayCap(owner.id, actor, input);
        }
        await this.caps.set(owner, input.scope, input.subject, input.monthlyCredits, actor.userId);
    }

    /** Only a role below the level of [actor], or a member whose role is below it (rule 1 of the roles). */
    private async assertMayCap(organizationId: string, actor: RoleActor, input: CapInput): Promise<void> {
        if (input.scope === "role") {
            const role = (await this.roles.list(actor, organizationId, "en")).find(entry => entry.code === input.subject);
            if (role === undefined) throw new CreditError("not_found", `The role "${input.subject}" does not exist in this company`);
            assertCanManageLevel(actor, role.level, "role");
            return;
        }
        const roleCode = await this.caps.roleOfMember(organizationId, input.subject);
        if (roleCode === null) throw new CreditError("not_found", "The person is not a member of this company");
        // Its own cap too: its level is not below its own (who is above it can)
        assertCanManageLevel(actor, await this.permissions.levelOf(roleCode, organizationId), "user");
    }

    /** The exceptions of people (the ones [viewer] may see: their role is below its level), with their names and what they used. */
    private async peopleOf(organizationId: string, walletId: number, rows: Array<{ subject: string; monthly_credits: number }>, viewer: RoleActor,
                           now: Date): Promise<NonNullable<CapsView["people"]>> {
        if (rows.length === 0) return [];
        const dataSource = await Database.getInstance();
        const ids = rows.map(row => row.subject);
        const users: Array<{ id: string; first_name: string | null; last_name: string | null; email: string | null }> = await dataSource.query(
            "SELECT id, first_name, last_name, email FROM users WHERE id IN (?)", [ids]);
        const byId = new Map(users.map(user => [String(user.id), user]));
        const used = await this.caps.usedByPerson(walletId, now);
        const people: NonNullable<CapsView["people"]> = [];
        for (const row of rows) {
            const roleCode = await this.caps.roleOfMember(organizationId, row.subject);
            if (!canManageLevel(viewer, await this.permissions.levelOf(roleCode, organizationId))) continue;
            const user = byId.get(row.subject);
            const name = [user?.first_name, user?.last_name].filter(part => typeof part === "string" && part.trim() !== "").join(" ");
            people.push({ user_id: row.subject, name: name !== "" ? name : (user?.email ?? row.subject), email: user?.email ?? null,
                          role_code: roleCode, monthly_credits: Number(row.monthly_credits), used: used.get(row.subject) ?? 0 });
        }
        return people.sort((a, b) => a.name.localeCompare(b.name));
    }
}
