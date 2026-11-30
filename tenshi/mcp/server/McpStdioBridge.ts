import readline from "readline";
import { JSON_RPC_ERRORS, rpcError } from "tenshi/mcp/McpProtocol";

/*
    The MCP server of Tenshi over stdio, for development. Many MCP clients (desktop
    assistants, editors) start a local program and talk to it through its standard input and output,
    one JSON-RPC message per line. This bridge is that program: it sends every line to POST /mcp of a
    Tenshi that is running, with an MCP token, and writes each answer as one line. Nothing else changes:
    the tools, the permissions, the tenant, the credits and the audit are the ones of the HTTP endpoint.

        npm run mcp:stdio          (TENSHI_MCP_URL, default http://localhost:<SERVER.PORT>/mcp)

    The token is NEVER an argument of the command (it would stay in the shell history and in the list
    of processes): it is the variable TENSHI_MCP_TOKEN of the environment, that the MCP client sets in
    its own configuration ("env").
*/

export interface StdioBridgeOptions {
    /** The endpoint of the MCP server of Tenshi */
    url: string;
    /** An MCP token (tmcp_...) */
    token: string;
    input: NodeJS.ReadableStream;
    output: NodeJS.WritableStream;
    /** The fetch of Node (a test gives its own) */
    fetch?: typeof fetch;
}

/** The line to write for one line read (null: nothing, the line was a notification or empty). */
export async function bridgeLine(line: string, options: Pick<StdioBridgeOptions, "url" | "token" | "fetch">): Promise<string | null> {
    if (line.trim() === "") return null;
    let message: any;
    try {
        message = JSON.parse(line);
    } catch {
        return JSON.stringify(rpcError(null, JSON_RPC_ERRORS.PARSE_ERROR, "The line is not JSON"));
    }
    const id = message && typeof message === "object" && (typeof message.id === "string" || typeof message.id === "number") ? message.id : null;
    try {
        const answer = await (options.fetch ?? fetch)(options.url, {
            method: "POST",
            headers: { Authorization: `Bearer ${options.token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
            body: JSON.stringify(message),
        });
        const text = await answer.text();
        if (answer.status === 202 || text.trim() === "") return null;
        try {
            const parsed = JSON.parse(text);
            if (parsed && parsed.jsonrpc === "2.0") return JSON.stringify(parsed);
        } catch {
            // Not JSON-RPC: said below
        }
        return JSON.stringify(rpcError(id, JSON_RPC_ERRORS.INTERNAL_ERROR, `Tenshi answered ${answer.status}`));
    } catch (error) {
        return JSON.stringify(rpcError(id, JSON_RPC_ERRORS.INTERNAL_ERROR, `Tenshi cannot be reached at ${options.url}: ${String((error as any)?.message ?? error).slice(0, 200)}`));
    }
}

/** Reads the lines of [input] one after the other and writes their answers to [output]; resolves when [input] ends. */
export async function runStdioBridge(options: StdioBridgeOptions): Promise<void> {
    const lines = readline.createInterface({ input: options.input, crlfDelay: Infinity });
    for await (const line of lines) {
        const answer = await bridgeLine(line, options);
        if (answer !== null) options.output.write(`${answer}\n`);
    }
}
