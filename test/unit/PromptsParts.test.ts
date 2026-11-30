import fs from 'fs';
import path from 'path';
import ConfigManager, { normalizeGuardrailsConfig } from '@TenshiJS/config/ConfigManager';
import { AIClient } from '@TenshiJS/ai/AIClient';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { runAgent } from '@TenshiJS/ai/agents/Agent';
import { PromptHandle, prompts, resetPromptRegistry } from '@TenshiJS/ai/prompts/PromptRegistry';
import { checkPromptContent } from '@TenshiJS/ai/prompts/PromptContent';
import { parsePromptFile } from '@TenshiJS/ai/prompts/PromptFiles';
import { findSensitive } from '@TenshiJS/ai/guardrails/SensitiveData';
import { judgeAnswer } from '@TenshiJS/ai/evals/Judge';
import { parseDataset } from '@TenshiJS/ai/evals/EvalTypes';
import { runEval } from '@TenshiJS/ai/evals/EvalRunner';
import { AiPrompt } from '@TenshiJS/entity/AiPrompt';
import { AiPromptVersion } from '@TenshiJS/entity/AiPromptVersion';
import { AIBasicService } from '@TenshiJS/builtin/ai/services/AIBasicService';
import { promptDetailToResponse, promptToResponse, versionToResponse } from '@TenshiJS/builtin/prompts/dtos/PromptDTO';
import {
    keyParam, readActivateFlag, readDescriptionBody, readExperimentBody, readPromptBody, readRenderBody, readVersionBody, readVersionBodyNumber, versionParam,
} from '@TenshiJS/builtin/prompts/validations/PromptValidations';
import { promptsModule } from '@TenshiJS/builtin/prompts/PromptsModule';
import { newRunId } from '../support/testEnv';

/*
    F2b, the smaller parts of the registry of prompts: the readers of the bodies of the admin routes, the
    answers (DTO), the module, a prompt file with its model, and the code that needs a schema or a
    system prompt and does not get it.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const tmp = path.resolve(__dirname, '../../.tmp-test', `prompt-parts-${run}`);
const req = (body: unknown, params: Record<string, string> = {}) => ({ body, params } as any);

afterEach(() => {
    jest.restoreAllMocks();
    config.AI.GUARDRAILS = normalizeGuardrailsConfig({});
});

afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    resetPromptRegistry();
});

describe('the readers of the admin routes', () => {
    it('the path and the bodies', () => {
        expect(keyParam(req({}, { key: 'support.reply' }))).toBe('support.reply');
        expect(() => keyParam(req({}, {}))).toThrow('lowercase words');
        expect(versionParam(req({}, { version: '3' }))).toBe(3);
        expect(() => versionParam(req({}, { version: '0' }))).toThrow('version must be');
        expect(readPromptBody(req({ key: 'a.b', description: '  Hi  ' }))).toEqual({ key: 'a.b', description: 'Hi' });
        expect(readPromptBody(req({ key: 'a.b', description: '   ' }))).toEqual({ key: 'a.b', description: null });
        expect(() => readPromptBody(req({ key: 'a.b', description: 5 }))).toThrow('description must be a text');
        expect(() => readPromptBody(req(null))).toThrow('lowercase words');
        expect(readDescriptionBody(req([]))).toBeNull();
        expect(readVersionBody(req({ template: 't', model: 'm', temperature: 1, output_schema: { type: 'object' }, notes: ' n ' }), false))
            .toEqual({ template: 't', model: 'm', temperature: 1, outputSchema: { type: 'object' }, notes: 'n' });
        expect(readVersionBody(req({ output_schema: null }), true)).toEqual({ outputSchema: null });
        expect(() => readVersionBody(req({ notes: 'x' }), false)).toThrow('template is required');
        expect(readActivateFlag(req({ activate: false }))).toBe(false);
        expect(readActivateFlag(req({}))).toBe(true);
        expect(readVersionBodyNumber(req({ version: 2 }))).toBe(2);
        expect(readExperimentBody(req({ version: 2, flag: 'beta' }))).toEqual({ version: 2, percent: 0, flag: 'beta' });
        expect(readExperimentBody(req({ version: 2, percent: 40 }))).toEqual({ version: 2, percent: 40, flag: null });
        expect(readRenderBody(req({}))).toEqual({ values: {}, version: null });
        expect(readRenderBody(req({ variables: { a: 1 }, version: 0 }))).toEqual({ values: { a: 1 }, version: 0 });
    });

    it('the answers and the module', () => {
        const prompt = Object.assign(new AiPrompt(), { id: 1, key: 'a.b', description: null, active_version_id: 10, previous_version_id: 99,
                                                       experiment_version_id: 11, experiment_percent: 20, experiment_flag: null });
        const version = Object.assign(new AiPromptVersion(), { id: 10, version: 1, status: 'published', source: 'admin', template: 'x', variables: '[{"name":"a","raw":true}]',
                                                               model: null, temperature: null, output_schema: null, notes: null, content_hash: 'h' });
        const answer = promptToResponse(prompt, new Map([[10, version]]));
        expect(answer).toEqual(expect.objectContaining({ active_version: 1, previous_version: null, experiment: { version: null, percent: 20, flag: null } }));
        expect(promptToResponse({ ...prompt, active_version_id: null, experiment_version_id: null } as AiPrompt, new Map())).toEqual(expect.objectContaining({ active_version: null, experiment: null }));
        expect(promptDetailToResponse(prompt, [version]).versions).toEqual([expect.objectContaining({ variables: [{ name: 'a', raw: true }] })]);
        expect(versionToResponse({ ...version, variables: 'bad' } as AiPromptVersion).variables).toEqual([]);
        expect(promptsModule.name).toBe('prompts');
        expect(promptsModule.dependsOn).toEqual([]);
        expect(promptsModule.permissions!.map(permission => permission.key ?? permission.module)).toEqual(['AI_PROMPT', 'prompts.publish']);
        expect(promptsModule.auditedActions).toEqual(expect.arrayContaining(['ai_prompt_version.published', 'ai_prompt.rolled_back', 'ai_prompt.integrity_failed']));
    });
});

describe('prompt files and contents', () => {
    it('a file with its model and temperature: the request carries them; a blank line opens the frontmatter', async () => {
        fs.mkdirSync(tmp, { recursive: true });
        fs.writeFileSync(path.join(tmp, 'test.parts.md'), '---\n\nmodel: small-model\ntemperature: 0.7\n---\nSay {{word}}');
        const dirs = config.AI.PROMPTS.SEED_DIRS;
        config.AI.PROMPTS.SEED_DIRS = [tmp];
        resetPromptRegistry();
        try {
            const rendered = await prompts.get('test.parts').render({ word: 'hi' });
            expect(rendered.toRequest()).toEqual({ model: 'small-model', temperature: 0.7, messages: [{ role: 'user', content: 'Say hi' }] });
        } finally {
            config.AI.PROMPTS.SEED_DIRS = dirs;
            resetPromptRegistry();
        }
        expect(() => checkPromptContent({})).toThrow('not empty');
        expect(() => parsePromptFile('---\nkey: a.b\n---\n', 'empty.md')).toThrow('empty.md: The prompt is not valid');
    });
});

describe('what needs a schema or a system prompt', () => {
    const noSchema = async function (this: PromptHandle) {
        return { key: this.key, version: 4, variant: 'active', origin: 'database', text: 'Judge it', model: null, temperature: null, outputSchema: null,
                 toRequest: () => ({ messages: [] }), context: (c: any) => c } as any;
    };

    it('the judge and the structured sample refuse a version without output_schema', async () => {
        jest.spyOn(PromptHandle.prototype, 'render').mockImplementation(noSchema);
        const client = new AIClient(new FakeProvider(), { profile: 'test' });
        await expect(judgeAnswer('Something', { rubric: 'r', client, context: { purpose: 'x' } })).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('evals.judge v4') });
        await expect(new AIBasicService().extractTask({ userId: 'u', isAdmin: false }, 'Do it')).rejects.toMatchObject({ code: 'invalid' });
    });

    it('an agent needs a role or a prompt; a dataset without cases has no version', async () => {
        const client = new AIClient(new FakeProvider(), { profile: 'test' });
        await expect(runAgent({ name: 'nobody' }, 'x', { clientFor: () => client, call: { purpose: 'x' } })).rejects.toThrow('needs a role or a prompt');
        const report = await runEval(parseDataset({ name: 'empty', prompt: 'ai.chat', min_cases: 1, metrics: [{ type: 'exact' }], cases: [] }), { client });
        expect(report.prompt).toEqual({ key: 'ai.chat', version: 0, origin: 'none' });
        expect(report.metrics[0].status).toBe('insufficient_data');
    });

    it('two secrets in one place count once; INPUT false lets the user text go as it is', async () => {
        const token = ['e' + 'yJhbGciOiJIUzI1NiJ9', 'e' + 'yJzdWIiOiJhYmMifQ', 'c2lnbmF0dXJlLXZhbHVl'].join('.');
        expect(findSensitive(`access_token=${token}`).map(match => match.kind)).toEqual(['jwt']);
        config.AI.GUARDRAILS = normalizeGuardrailsConfig({ SENSITIVE_DATA: { INPUT: false } });
        const fake = new FakeProvider({ replies: ['ok'] });
        await new AIClient(fake, { profile: 'test' }).chat({ messages: [{ role: 'user', content: `password=${'p'.repeat(10)}` }] }, { purpose: 'x' });
        expect(fake.requests[0].messages[0].content).toBe(`password=${'p'.repeat(10)}`);
    });
});
