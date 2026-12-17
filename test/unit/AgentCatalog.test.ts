import { readFileSync } from 'fs';
import { join } from 'path';
import { organizationsModule } from '@TenshiJS/builtin/organization/OrganizationsModule';
import { readAgentFields, AgentField } from '@TenshiJS/ai/agents/AgentRuns';
import { crossesRunCap, RunCapPauseError } from '@TenshiJS/ai/agents/RunBudget';
import { errorTextOf, offeredToAgents } from '@TenshiJS/ai/agents/AppTools';
import { pauseActions } from '@TenshiJS/ai/agents/RunMessages';
import { answerForAgent, bindTool, withoutHidden } from '@TenshiJS/mcp/server/McpToolSchemas';

/*
    3.1.22: the pieces of the catalog of agents without a database: the form of an agent read from the input of a run,
    the cap of credits of one run, which tools of the app an agent gets, and the actions of a pause at the cap.
*/

describe('3.1.22: the catalog of agents', () => {
    const fields: AgentField[] = [
        { name: 'task', kind: 'long_text', required: true, max: 20 },
        { name: 'count', kind: 'number', min: 1, max: 5 },
        { name: 'tone', kind: 'choice', choices: ['formal', 'friendly'] },
    ];

    it('reads the fields of a form: trimmed, within their limits, a choice among its choices', () => {
        expect(readAgentFields(fields, { task: '  Invite Ana  ', count: '3', tone: 'formal', other: 'x' })).toEqual({ task: 'Invite Ana', count: 3, tone: 'formal' });
        expect(readAgentFields(fields, { task: 'Hi', count: '' })).toEqual({ task: 'Hi' });
        expect(() => readAgentFields(fields, {})).toThrow('"task" is required');
        expect(() => readAgentFields(fields, { task: '   ' })).toThrow('"task" is required');
        expect(() => readAgentFields(fields, { task: 'x'.repeat(21) })).toThrow('"task" must have at most 20 characters');
        expect(() => readAgentFields(fields, { task: 'Hi', count: 6 })).toThrow('"count" must be a number from 1 to 5');
        expect(() => readAgentFields(fields, { task: 'Hi', tone: 'rude' })).toThrow('"tone" must be one of formal, friendly');
        expect(() => readAgentFields(fields, { task: 3 })).toThrow('"task" must be a text');
        expect(() => readAgentFields(fields, null)).toThrow('"task" is required');
    });

    it('the cap of a run: only a call that would pass it pauses (reaching it exactly does not)', () => {
        expect(crossesRunCap(null, 100)).toBe(false);
        expect(new RunCapPauseError(3, 5, 4).detail).toEqual({ credits: 'run_cap', used: 3, cap: 5, needed: 4 });
        expect(crossesRunCap({ override: false, cap: null, used: () => 90 }, 100)).toBe(false);
        expect(crossesRunCap({ override: false, cap: 50, used: () => 40 }, 10)).toBe(false);
        expect(crossesRunCap({ override: false, cap: 50, used: () => 40 }, 11)).toBe(true);
        // An override of the percent of the period does not lift the cap of the run
        expect(crossesRunCap({ override: true, cap: 50, used: () => 50 }, 1)).toBe(true);
    });

    it('an agent never gets the tools of /ai nor the ones declared forAgents: false', () => {
        const binding = (path: string) => ({ method: 'get', path, pathParams: [], queryParams: [], hasBody: false, bodyAsArgument: false, inputSchema: {} });
        expect(offeredToAgents({ binding: binding('/organization_member/get_all') })).toBe(true);
        expect(offeredToAgents({ binding: binding('/ai/chat') })).toBe(false);
        expect(offeredToAgents({ binding: binding('/ai') })).toBe(false);
        expect(offeredToAgents({ binding: binding('/aid/list') })).toBe(true);
        expect(offeredToAgents({ binding: binding('/rag/ask'), forAgents: false })).toBe(false);
    });

    it('a pause at the cap of the run goes on with a higher cap or closes', () => {
        expect(pauseActions('budget', { credits: 'run_cap', used: 40, cap: 50 })).toEqual([
            { action: 'continue', body: { max_credits: '...' } }, { action: 'close', body: null }]);
        expect(pauseActions('budget', { percent: 90 })).toEqual([{ action: 'continue', body: null }, { action: 'close', body: null }]);
    });
});

describe('3.1.22: the keys a tool hides from the models', () => {
    it('removes them at any depth and leaves the rest as it was', () => {
        const answer = { status: { id: 1 }, data: { id: 5, email: 'a@example.com', token: 'secret', accept_url: 'http://x/secret', items: [{ token: 't', name: 'n' }] } };
        expect(withoutHidden(answer, ['token', 'accept_url'])).toEqual({ status: { id: 1 }, data: { id: 5, email: 'a@example.com', items: [{ name: 'n' }] } });
        expect(answer.data.token).toBe('secret');
        expect(withoutHidden('text', ['token'])).toBe('text');
        expect(withoutHidden(answer, [])).toBe(answer);
    });
});

describe('3.1.22: the error of a route for an agent', () => {
    it('says the status message and the detail, like MCP', () => {
        expect(errorTextOf(400, { status: { message: 'Validations Error' }, info: 'Unknown role code' })).toBe('Validations Error: Unknown role code');
        expect(errorTextOf(500, null)).toBe('HTTP 500');
        expect(errorTextOf(404, { status: { message: 'Not Found' } })).toBe('Not Found');
    });

    it('3.1.23: a tool offers only the arguments it explains, and the model reads only the useful keys', () => {
        const doc = { paths: { '/people': { get: { parameters: [
            { name: 'page', in: 'query', schema: { type: 'integer' } }, { name: 'q', in: 'query', schema: { type: 'string', description: 'Text searched in: name' } },
            { name: 'team', in: 'query', required: true, schema: { type: 'string' } },
        ] } } } };
        expect(bindTool(doc, { operation: 'GET /people', arguments: { q: 'Part of a name' } })!.inputSchema).toEqual({
            type: 'object', additionalProperties: false, required: ['team'],
            properties: { q: { type: 'string', description: 'Part of a name' }, team: { type: 'string' } },
        });
        expect(Object.keys(bindTool(doc, { operation: 'GET /people' })!.inputSchema.properties!)).toEqual(['page', 'q', 'team']);

        const tool = { fields: ['name', 'role'], hidden: ['token'] };
        const body = { status: { id: 1 }, data: [{ id: 'x-1', name: 'Ana', role: 'admin', token: 'secret', created_date: '2026-01-01' }] };
        expect(answerForAgent(body, tool, {})).toEqual([{ name: 'Ana', role: 'admin' }]);
        // A page of a longer list says how many there are; an empty one with filters says that it was filtered
        expect(answerForAgent({ ...body, pagination: { total: 40 } }, tool, {})).toEqual({ rows: [{ name: 'Ana', role: 'admin' }], total: 40, note: 'These are 1 of 40.' });
        expect(answerForAgent({ data: [] }, tool, { q: 'team' })).toEqual({ rows: [], note: 'Nothing matches q=team. Call it again without these arguments to see everything.' });
        expect(answerForAgent({ data: [] }, tool, {})).toEqual([]);
        expect(answerForAgent({ data: { id: 5, name: 'Ana', token: 'secret' } }, tool, {})).toEqual({ name: 'Ana' });
    });

    it('3.1.23: every argument and field the tools of Tenshi name exists in its route', () => {
        const document = JSON.parse(readFileSync(join(__dirname, '../../openapi.json'), 'utf8'));
        for (const tool of organizationsModule.mcpTools ?? []) {
            const all = bindTool(document, { operation: tool.operation, fixed: tool.fixed })!;
            for (const name of Object.keys(tool.arguments ?? {})) expect([tool.name, name, name in (all.inputSchema.properties ?? {})]).toEqual([tool.name, name, true]);
        }
    });
});
