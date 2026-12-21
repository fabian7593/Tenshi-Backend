import { config } from "@TenshiJS/index";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { McpToken } from "@TenshiJS/entity/McpToken";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { recordAudit } from "@TenshiJS/audit/AuditRecorder";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import { McpError } from "@TenshiJS/mcp/McpErrors";
import { McpTokenRepository, newMcpToken, tokenCompanyOf } from "@TenshiJS/mcp/server/McpTokens";
import { tokensAllowedIn } from "@TenshiJS/mcp/server/McpOrganizationAccess";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { TokenInput } from "@TenshiJS/builtin/mcp/validations/McpValidations";

/*
    The MCP tokens of a user (module mcp): what a user gives to its MCP client.

      - a token is shown ONCE (POST /mcp/tokens); only its SHA-256 is kept;
      - its scope (tools) must name tools the modules declare (GET /mcp/tools lists the ones of the
        user); it never gives more than the permissions of the user, checked again on every call;
      - it lives MCP.SERVER.TOKEN_DAYS at most, and a user has at most MCP.SERVER.MAX_TOKENS_PER_USER
        tokens that still work;
      - multi-tenant: it works in the organization of the session that created it, and the list and the
        revocation are about the tokens of the organization of the session (phase 4); a company that does not
        let its people connect their own AI refuses new tokens (mcp_organization_settings);
      - phase 4: it ends on the date the person chose (expires_at), at most MCP.SERVER.TOKEN_DAYS ahead;
      - creating and revoking are security events of the audit trail, in the same transaction.
*/

export class McpTokenAdminService {

    /** The tokens of [userId] (multi-tenant: in [organizationId], the company of the session), the newest first. */
    list(userId: string, organizationId: string | null = null): Promise<McpToken[]> {
        return withTransaction(manager => new McpTokenRepository(manager).listOf(userId, tokenCompanyOf(organizationId)));
    }

    /** A new token for the user of [jwt]; answers the row and the token itself (shown once). */
    async create(jwt: JWTObject, input: TokenInput, context: EventContext): Promise<{ token: McpToken; secret: string }> {
        const settings = config.MCP.SERVER;
        if (input.tools !== null) {
            const declared = new Set(moduleRegistry.mcpTools().map(tool => tool.name));
            const unknown = input.tools.filter(tool => !declared.has(tool));
            if (unknown.length > 0) throw new McpError("invalid", `Unknown tools: ${unknown.slice(0, 5).join(", ")} (GET /mcp/tools lists yours)`);
        }
        const userId = String(jwt.id);
        const now = new Date();
        const organizationId = jwt.org ?? null;
        return withTransaction(async (manager) => {
            if (isMultiTenant() && organizationId && !(await tokensAllowedIn(organizationId, manager))) {
                throw new McpError("organization_off", "Your company does not let its people connect their own AI (its owner or an admin can turn it on)");
            }
            const repository = new McpTokenRepository(manager);
            if (await repository.countUsable(userId, now) >= settings.MAX_TOKENS_PER_USER) {
                throw new McpError("conflict", `A user can have at most ${settings.MAX_TOKENS_PER_USER} MCP tokens that work (MCP.SERVER.MAX_TOKENS_PER_USER): revoke one first`);
            }
            const { secret, hash, prefix } = newMcpToken();
            const token = await repository.insert({
                user_id: userId, organization_id: organizationId, name: input.name, token_hash: hash, token_prefix: prefix,
                tools: input.tools === null ? null : JSON.stringify(input.tools),
                expires_at: input.expiresAt ?? new Date(now.getTime() + input.expiresInDays * 86_400_000), created_date: now,
            });
            await recordAudit({
                action: "mcp.token_created", entity: "mcp_token", entityId: token.id, security: true, context,
                changes: { name: input.name, token_prefix: prefix, tools: input.tools, expires_at: token.expires_at, organization_id: token.organization_id },
            }, manager);
            return { token, secret };
        });
    }

    /**
     * Revokes the token [id] of [userId] (another user's token, or multi-tenant one of another company than
     * [organizationId], is "not_found"). Revoking it twice is harmless.
     */
    async revoke(userId: string, id: number, context: EventContext, organizationId: string | null = null): Promise<McpToken> {
        return withTransaction(async (manager) => {
            const repository = new McpTokenRepository(manager);
            const token = await repository.findOwned(userId, id, tokenCompanyOf(organizationId));
            if (token === null) throw new McpError("not_found", "The MCP token does not exist");
            if (token.revoked_date === null || token.revoked_date === undefined) {
                const now = new Date();
                await repository.revoke(token.id, now);
                token.revoked_date = now;
                await recordAudit({
                    action: "mcp.token_revoked", entity: "mcp_token", entityId: token.id, security: true, context,
                    changes: { name: token.name, token_prefix: token.token_prefix },
                }, manager);
            }
            return token;
        });
    }
}
