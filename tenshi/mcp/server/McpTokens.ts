import { EntityManager, IsNull } from "typeorm";
import { Database } from "tenshi/persistance/TypeORMConnection";
import JWTObject from "tenshi/objects/JWTObject";
import { McpToken } from "tenshi/entity/McpToken";
import { randomToken, sha256Hex } from "tenshi/security/randomTokens";
import { identityCan, identityOfUser } from "tenshi/rbac/UserIdentity";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { tokensAllowedIn } from "tenshi/mcp/server/McpOrganizationAccess";

/*
    The tokens of the MCP server of Tenshi: "token con alcance".

    An MCP client (the AI assistant of a user) sends "Authorization: Bearer tmcp_<43 random characters>".
    Only the SHA-256 of the token is stored (mcp_tokens.token_hash): a copy of the database does not
    give working tokens. On EVERY request the token is checked again:

      - it exists, it is not revoked and it did not expire;
      - its user exists, is active and did not close all its sessions after the token was created;
      - multi-tenant: the user is still an active member of the organization of the token;
      - the role of the user (in that organization) has the permission mcp.connect;
      - multi-tenant: the organization still lets its people connect their own AI (phase 4).

    Its scope (mcp_tokens.tools) narrows the tools; it never gives more than the permissions of the user.
*/

/** The start of every token of the MCP server (so a leaked one is easy to recognize and to scan for). */
export const MCP_TOKEN_PREFIX = "tmcp_";

/** The permission that lets a user connect an MCP client to Tenshi (create tokens and use them). */
export const MCP_CONNECT_PERMISSION = "mcp.connect";

/** The form of a token: the prefix and 43 base64url characters (256 random bits). */
const TOKEN_FORM = /^tmcp_[A-Za-z0-9_-]{43}$/;

/** How often the last use of a token is written (at most). */
const LAST_USED_WRITE_MS = 60_000;

/** A new token (shown once) and what is stored of it. */
export function newMcpToken(): { secret: string; hash: string; prefix: string } {
    const secret = `${MCP_TOKEN_PREFIX}${randomToken(32)}`;
    return { secret, hash: sha256Hex(secret), prefix: secret.slice(0, 12) };
}

/** The token of an Authorization header ("Bearer tmcp_..."), or null when it has no token of that form. */
export function bearerTokenOf(header: unknown): string | null {
    const value = Array.isArray(header) ? header[0] : header;
    const match = /^Bearer\s+(\S+)$/i.exec(String(value ?? "").trim());
    return match && TOKEN_FORM.test(match[1]) ? match[1] : null;
}

/** Why a token was refused. */
export type McpAuthFailure = "missing" | "unknown" | "revoked" | "expired" | "user_inactive" | "no_permission" | "organization_off";

export type McpAuthResult =
    | { ok: true; token: McpToken; identity: JWTObject; scope: string[] | null }
    | { ok: false; reason: McpAuthFailure; tokenPrefix: string | null };

/** The scope of a token: the list of its tools, or null for every tool of the user. */
export function scopeOf(token: Pick<McpToken, "tools">): string[] | null {
    if (token.tools === null || token.tools === undefined) return null;
    try {
        const tools = JSON.parse(token.tools);
        return Array.isArray(tools) ? tools.filter((name): name is string => typeof name === "string") : [];
    } catch {
        // A scope that cannot be read gives nothing (it never opens every tool)
        return [];
    }
}

/**
 * Phase 4: the company a list of tokens is about. Multi-tenant: the tokens of the active company of the session
 * (null: the ones made outside any company), so a person sees and revokes in a company only what works there.
 * Single mode: undefined, every token of the person.
 */
export function tokenCompanyOf(organizationId: string | null | undefined): string | null | undefined {
    return isMultiTenant() ? (organizationId ?? null) : undefined;
}

/** The where of the tokens of [userId] in [company] (see tokenCompanyOf). */
function ownedWhere(userId: string, company: string | null | undefined): Record<string, unknown> {
    const where: Record<string, unknown> = { user_id: userId, is_deleted: false };
    if (company !== undefined) where.organization_id = company === null ? IsNull() : company;
    return where;
}

/** The name an MCP client gives in initialize (clientInfo.name), kept as plain text: letters, digits, spaces and . _ - ( ) / */
export function clientNameOf(params: unknown): string | null {
    const name = (params as any)?.clientInfo?.name;
    if (typeof name !== "string") return null;
    const clean = name.replace(/[^\p{L}\p{N} ._()/-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 100);
    return clean === "" ? null : clean;
}

/** The reads and writes of mcp_tokens, with the EntityManager of the caller. */
export class McpTokenRepository {
    constructor(private readonly manager: EntityManager) {}

    findByHash(hash: string): Promise<McpToken | null> {
        return this.manager.findOne(McpToken, { where: { token_hash: hash, is_deleted: false } });
    }

    /** The token [id] of [userId] in [company] (see tokenCompanyOf; another user's token, or one of another company, is null). */
    findOwned(userId: string, id: number, company: string | null | undefined = undefined): Promise<McpToken | null> {
        return this.manager.findOne(McpToken, { where: { id, ...ownedWhere(userId, company) } });
    }

    /** The tokens of [userId] in [company] (see tokenCompanyOf), the newest first. */
    listOf(userId: string, company: string | null | undefined = undefined): Promise<McpToken[]> {
        return this.manager.find(McpToken, { where: ownedWhere(userId, company), order: { id: "DESC" } });
    }

    /** How many tokens of [userId] still work (not revoked, not expired). */
    async countUsable(userId: string, now: Date): Promise<number> {
        const [row] = await this.manager.query(
            "SELECT COUNT(*) AS total FROM mcp_tokens WHERE user_id = ? AND is_deleted = 0 AND revoked_date IS NULL AND expires_at > ?", [userId, now]);
        return Number(row?.total ?? 0);
    }

    insert(values: Partial<McpToken>): Promise<McpToken> {
        return this.manager.save(McpToken, Object.assign(new McpToken(), { is_deleted: false, ...values }));
    }

    async revoke(id: number, when: Date): Promise<void> {
        await this.manager.update(McpToken, { id }, { revoked_date: when, updated_date: when });
    }

    async touch(id: number, when: Date): Promise<void> {
        await this.manager.update(McpToken, { id }, { last_used_at: when });
    }

    /** Phase 4: where the token is used now (the name of its MCP client). */
    async recordClient(id: number, client: string, when: Date): Promise<void> {
        await this.manager.update(McpToken, { id }, { last_client: client, last_used_at: when });
    }
}

/** Checks the token of an Authorization header (see the top of the file). */
export async function authenticateMcpToken(header: unknown, now: Date = new Date(), manager: EntityManager | null = null): Promise<McpAuthResult> {
    const secret = bearerTokenOf(header);
    if (secret === null) return { ok: false, reason: "missing", tokenPrefix: null };
    const tokenPrefix = secret.slice(0, 12);
    const repository = new McpTokenRepository(manager ?? (await Database.getInstance()).manager);
    const token = await repository.findByHash(sha256Hex(secret));
    if (token === null) return { ok: false, reason: "unknown", tokenPrefix };
    if (token.revoked_date !== null && token.revoked_date !== undefined) return { ok: false, reason: "revoked", tokenPrefix };
    if (new Date(token.expires_at).getTime() <= now.getTime()) return { ok: false, reason: "expired", tokenPrefix };

    const identity = await identityOfUser(token.user_id, token.organization_id, { notBefore: new Date(token.created_date), manager });
    if (identity === null) return { ok: false, reason: "user_inactive", tokenPrefix };
    if (!(await identityCan(identity, MCP_CONNECT_PERMISSION))) return { ok: false, reason: "no_permission", tokenPrefix };
    if (isMultiTenant() && token.organization_id && !(await tokensAllowedIn(token.organization_id, manager))) {
        return { ok: false, reason: "organization_off", tokenPrefix };
    }

    if (!token.last_used_at || now.getTime() - new Date(token.last_used_at).getTime() >= LAST_USED_WRITE_MS) {
        await repository.touch(token.id, now);
    }
    return { ok: true, token, identity, scope: scopeOf(token) };
}
