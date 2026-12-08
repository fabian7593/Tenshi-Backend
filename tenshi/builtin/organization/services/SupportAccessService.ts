import { randomUUID } from "crypto";
import { config } from "@TenshiJS/index";
import { User } from "@TenshiJS/entity/User";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import JWTService from "@TenshiJS/helpers/JWT";
import JWTObject from "@TenshiJS/objects/JWTObject";
import RequestHandler from "@TenshiJS/generics/RequestHandler/RequestHandler";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { ownerRoleCode } from "@TenshiJS/rbac/RoleGuard";
import { SupportClaim } from "@TenshiJS/tenancy/PlatformGuard";
import { markSessionsEnded } from "@TenshiJS/utils/nodeCacheUtils";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import UserDTO from "@TenshiJS/builtin/user/dtos/UserDTO";
import { claimsOf } from "@TenshiJS/builtin/auth/services/SessionService";
import { UserSessionService } from "@TenshiJS/builtin/auth/services/UserSessionService";
import { OrganizationRepository, OrganizationSupportVisitRepository, SupportVisitRow } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";
import { OrganizationRuleError, organizationRule } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

/*
    The platform console: "enter as support" (the super admin; the permission organization.support_access).

    A visit is a session of the super admin inside a company, with a reason, for at most TENANCY.SUPPORT_SESSION_MINUTES. It makes
    NO membership: no seat, nobody in the list of members, no invitation. Its tokens carry the claim "sup" (the mode, the visit and
    the moment it ends) and the role of the owner of the company, so support sees what the owner sees (mode read: nothing can be
    changed) or acts like the owner except handing the company over and closing it (mode write). TENANCY.SUPPORT_ACCESS says which
    mode is allowed, and it is deployment config on purpose: nobody can widen it from a screen. The visit is audited (every audit row
    written during it says via "support" and the visit) and the company reads its visits (GET /organization/support_visits).

    The super admin holds one open visit at a time: opening a new one ends the old one. A visit ends by itself at its time (a refresh
    after it answers 401 support_visit_ended), when the super admin ends it, when it switches to another company, or when the
    company is suspended or closed.
*/

/** The fields of a visit the company (and the console) read. */
export interface SupportVisitView {
    id: string;
    organization_id: string;
    user_name: string | null;
    reason: string;
    mode: "read" | "write";
    started_at: string;
    ends_at: string;
    ended_at: string | null;
}

/** What starting a visit answers: new tokens (like POST /me/organization) and what the visit is. */
export interface SupportSessionStarted {
    access_token: string;
    refresh_token: string;
    screens_access: string[] | null;
    organization_id: string;
    organization_role: string;
    support: { visit_id: string; mode: "read" | "write"; reason: string; until: string };
}

const MINUTE_MS = 60 * 1000;

const notFound = () => new OrganizationRuleError("not_found", "The organization does not exist");

/** The mode the configuration allows now (off: none). */
export function supportAccessMode(): "off" | "read" | "write" {
    return config.TENANCY.SUPPORT_ACCESS;
}

export class SupportAccessService {

    constructor(private readonly organizations: OrganizationRepository = new OrganizationRepository(),
                private readonly visits: OrganizationSupportVisitRepository = new OrganizationSupportVisitRepository(),
                private readonly sessions: UserSessionService = new UserSessionService(),
                private readonly users: UserRepository = new UserRepository()) {}

    /**
     * POST /organization/support_session?id= { reason }: the super admin [jwt] enters [organizationId] (active or suspended; a
     * closed one answers 409 organization_closed). The session of the request ends and a new one starts there, with new tokens.
     */
    async start(jwt: JWTObject, organizationId: string, reason: string, reqHandler: RequestHandler, context: EventContext,
                now: Date = new Date()): Promise<SupportSessionStarted> {
        const mode = supportAccessMode();
        if (mode === "off") throw notFound();
        const userId = String(jwt.id);
        const organization = await this.organizations.findOrganization(organizationId);
        if (organization === null) throw notFound();
        if (organization.status === "closed") throw organizationRule("organization_closed", ConstMessagesJson.ORGANIZATION_IS_CLOSED);
        const sessionId = typeof jwt.sid === "string" ? jwt.sid : "";
        const previous = sessionId === "" ? null : await this.sessions.get(userId, sessionId);
        if (previous === null || previous.ended_at !== null) {
            throw new OrganizationRuleError("invalid", "This token has no open session: log in again");
        }
        const user: User | null = await this.users.findById(userId, true);
        if (!user) throw notFound();

        const visitId = randomUUID();
        // Whole seconds: the token, the table and the answers all say the same moment
        const endsAt = new Date(Math.floor((now.getTime() + config.TENANCY.SUPPORT_SESSION_MINUTES * MINUTE_MS) / 1000) * 1000);
        const ended: string[] = [];
        const newSessionId = await withTransaction(async () => {
            // One open visit at a time: the old ones end, with their sessions
            const open = await this.visits.lockOpenOf(userId);
            for (const old of open) {
                if (old.session_id) {
                    await this.sessions.end(old.session_id, "support_ended", userId).catch(() => false);
                    ended.push(old.session_id);
                }
                await eventBus.publish("organization.support_ended", { organizationId: old.organization_id, visitId: old.id, context });
            }
            await this.visits.endVisits(open.map(old => old.id), now);
            const id = await this.sessions.continueIn(previous, user, reqHandler, organization.id, "support");
            await this.visits.insertVisit({
                id: visitId, organization_id: organization.id, user_id: userId, reason, mode, started_at: now, ends_at: endsAt, session_id: id,
            });
            await eventBus.publish("organization.support_started", {
                organizationId: organization.id, visitId, mode, reason, until: endsAt.toISOString(), context,
            });
            return id;
        });
        await markSessionsEnded([previous.id, ...ended]);

        const ownerRole = ownerRoleCode();
        const support: SupportClaim = { m: mode, v: visitId, u: Math.floor(endsAt.getTime() / 1000) };
        const claims = { ...claimsOf(user, user.id, newSessionId, { id: organization.id, roleCode: ownerRole }), sup: support };
        const permissions = getPermissionService();
        const screens = await permissions.screensOf(ownerRole, organization.id);
        const refreshToken = JWTService.generateRefreshToken(claims);
        await this.sessions.recordRefreshToken(newSessionId, refreshToken);
        const answer = new UserDTO(reqHandler.getRequest()).tokenToResponse(JWTService.generateToken(claims), refreshToken, screens);
        return {
            ...answer, organization_id: organization.id, organization_role: ownerRole,
            support: { visit_id: visitId, mode, reason, until: endsAt.toISOString() },
        };
    }

    /**
     * The visit of the claim [support] must still be open: not ended by hand, not lapsed, and the configuration must still allow it.
     * A refresh uses it. Answers the visit, or null when it is over (its session is then closed too).
     */
    async openVisit(support: SupportClaim, now: Date = new Date()): Promise<{ id: string; mode: "read" | "write" } | null> {
        const visit = await this.visits.findVisit(support.v);
        const over = visit === null || visit.ended_at !== null || new Date(visit.ends_at) <= now || supportAccessMode() === "off";
        if (over) {
            if (visit !== null && visit.ended_at === null) {
                await this.visits.endVisits([visit.id], now);
                if (visit.session_id) await this.sessions.end(visit.session_id, "support_ended", null).catch(() => false);
            }
            return null;
        }
        return { id: visit.id, mode: visit.mode };
    }

    /** What /me/context says about the visit of the claim [support]: its mode, its end and its reason (null when the visit is gone). */
    async contextOf(support: SupportClaim, organizationId: string): Promise<{ mode: "read" | "write"; until: string; reason: string; organization_id: string } | null> {
        const visit = await this.visits.findVisit(support.v);
        if (visit === null) return null;
        return { mode: visit.mode, until: new Date(visit.ends_at).toISOString(), reason: visit.reason, organization_id: organizationId };
    }

    /** GET /organization/support_visits: the visits to [organizationId], the newest first, with the name (never the email) of who entered. */
    async visitsOf(organizationId: string, page: number, size: number): Promise<{ rows: SupportVisitView[]; total: number }> {
        const { rows, total } = await this.visits.listOf(organizationId, page, size);
        return { rows: rows.map(row => SupportAccessService.toView(row)), total };
    }

    static toView(row: SupportVisitRow): SupportVisitView {
        const { visit } = row;
        const name = [row.first_name, row.last_name].filter(part => typeof part === "string" && part.trim() !== "").join(" ").trim();
        // A visit that lapsed by its time was never closed by hand: it ended when its time came
        const lapsed = visit.ended_at === null && new Date(visit.ends_at) <= new Date();
        return {
            id: visit.id, organization_id: visit.organization_id, user_name: name !== "" ? name : null, reason: visit.reason, mode: visit.mode,
            started_at: new Date(visit.started_at).toISOString(), ends_at: new Date(visit.ends_at).toISOString(),
            ended_at: visit.ended_at !== null ? new Date(visit.ended_at).toISOString() : lapsed ? new Date(visit.ends_at).toISOString() : null,
        };
    }
}

let shared: SupportAccessService | null = null;

/**
 * The shared instance, made on its first use. Made at import time it would open the database as a side effect of an
 * import (the installer loads every module to read the catalog): see test/unit/ImportWithoutDatabase.test.ts.
 */
export function supportAccessService(): SupportAccessService {
    shared ??= new SupportAccessService();
    return shared;
}
