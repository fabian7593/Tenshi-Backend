import fs from "fs";
import ConfigManager, { resolveAppFile } from "tenshi/config/ConfigManager";
import JWTObject from "tenshi/objects/JWTObject";
import { moduleRegistry } from "tenshi/modules/ModuleRegistry";
import type { ModuleMcpPrompt, ModuleMcpTool } from "tenshi/modules/defineModule";
import { isSuperAdminRole } from "tenshi/rbac/SuperAdmin";
import { identityCan } from "tenshi/rbac/UserIdentity";
import { McpToolDescriptor } from "tenshi/mcp/McpProtocol";
import { bindTool, ToolBinding } from "tenshi/mcp/server/McpToolSchemas";
import { toolPersonOf } from "tenshi/mcp/server/ToolPerson";

/*
    What the MCP server of Tenshi offers: ONLY the tools and prompts the modules declare in
    defineModule (mcpTools, mcpPrompts), of the modules that are on, and of those ONLY the ones the user
    may use: its role has the permission of each one, and the scope of its MCP token names it (or the
    token has no scope). The permissions are read again on every request: a role that loses a
    permission loses its tool at once.

    The input of each tool comes from the OpenAPI document of the application (OPENAPI.FILE, written by
    npm run contract): a tool whose route is not in it is not offered (and the start says so once).
*/

/** A declared tool, ready to be offered: its declaration and how its arguments reach its route. */
export interface CatalogTool extends ModuleMcpTool {
    declaredBy: string;
    binding: ToolBinding;
}

let documentCache: { file: string; mtime: number; document: any } | null = null;
const warned = new Set<string>();

/** The OpenAPI document of the application (OPENAPI.FILE), or null when it is not there or cannot be read. */
export function applicationDocument(): any | null {
    const file = resolveAppFile(ConfigManager.getInstance().getConfig().OPENAPI.FILE);
    try {
        const mtime = fs.statSync(file).mtimeMs;
        if (documentCache === null || documentCache.file !== file || documentCache.mtime !== mtime) {
            documentCache = { file, mtime, document: JSON.parse(fs.readFileSync(file, "utf8")) };
        }
        return documentCache.document;
    } catch {
        return null;
    }
}

/** Forgets the document read and the warnings given (tests). */
export function resetMcpCatalog(): void {
    documentCache = null;
    warned.clear();
}

/** The declared tools of the modules that are on, with their binding (the ones without a route in the document are left out). */
export function catalogTools(): CatalogTool[] {
    const document = applicationDocument();
    const tools: CatalogTool[] = [];
    for (const tool of moduleRegistry.mcpTools()) {
        const binding = document === null ? null : bindTool(document, tool);
        if (binding === null) {
            if (!warned.has(tool.name)) {
                warned.add(tool.name);
                console.warn(`MCP: the tool "${tool.name}" of the module "${tool.declaredBy}" runs ${tool.operation}, which ` +
                    `${ConfigManager.getInstance().getConfig().OPENAPI.FILE} does not have: it is not offered (run npm run contract).`);
            }
            continue;
        }
        tools.push({ ...tool, binding });
    }
    return tools;
}

/** Whether a token with [scope] (null = every tool) may use the tool [name]. */
export function inScope(scope: string[] | null, name: string): boolean {
    return scope === null || scope.includes(name);
}

/** 3.1.25: [tool] with its words and its arguments for [identity], or null when it has nothing to offer them (ModuleMcpTool.prepare). */
async function preparedFor(tool: CatalogTool, identity: JWTObject): Promise<CatalogTool | null> {
    if (tool.prepare === undefined) return tool;
    const person = await toolPersonOf(String(identity.id), typeof identity.org === "string" ? identity.org : null);
    const own = await tool.prepare({ ...person, role: identity.role ?? null, isAdmin: isSuperAdminRole(identity.role) });
    if (own === null) return null;
    return { ...tool, description: own.description ?? tool.description, binding: own.inputSchema === undefined ? tool.binding : { ...tool.binding, inputSchema: own.inputSchema } };
}

/** The tools [identity] may use with a token of [scope], by name. */
export async function toolsFor(identity: JWTObject, scope: string[] | null): Promise<CatalogTool[]> {
    const allowed: CatalogTool[] = [];
    for (const tool of catalogTools()) {
        if (!inScope(scope, tool.name) || !(await identityCan(identity, tool.permission))) continue;
        const prepared = await preparedFor(tool, identity);
        if (prepared !== null) allowed.push(prepared);
    }
    return allowed.sort((a, b) => a.name.localeCompare(b.name));
}

/** The prompts [identity] may read, by key. */
export async function promptsFor(identity: JWTObject): Promise<Array<ModuleMcpPrompt & { declaredBy: string }>> {
    const allowed: Array<ModuleMcpPrompt & { declaredBy: string }> = [];
    for (const prompt of moduleRegistry.mcpPrompts()) {
        if (await identityCan(identity, prompt.permission)) allowed.push(prompt);
    }
    return allowed.sort((a, b) => a.key.localeCompare(b.key));
}

/** How tools/list describes [tool]. */
export function toolDescriptor(tool: CatalogTool): McpToolDescriptor {
    return {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.binding.inputSchema,
        annotations: { readOnlyHint: tool.readOnly === true, destructiveHint: tool.readOnly !== true, openWorldHint: false },
    };
}
