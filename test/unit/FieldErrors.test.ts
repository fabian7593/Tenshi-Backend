import fs from 'fs';
import path from 'path';
import { FIELD_ERROR_CODES, fieldError, fieldErrorsOf, invalidFactory, requiredFields } from '@TenshiJS/errors/FieldErrors';
import { RuleError } from '@TenshiJS/errors/RuleError';
import { answerRuleError, answerRuleErrorOrGeneral, RuleTable } from '@TenshiJS/errors/answerRuleError';
import { getMessage } from '@TenshiJS/utils/jsonUtils';
import HttpAction from '@TenshiJS/helpers/HttpAction';
import Validations from '@TenshiJS/helpers/Validations';
import { requiredNamesOf } from '@TenshiJS/helpers/RequiredFields';
import { parseRoleInput, parseRoleAssignment } from '@TenshiJS/builtin/role/validations/RoleValidations';
import { parsePlanBody } from '@TenshiJS/builtin/billing/validations/PlanValidations';
import { parseOrganizationName } from '@TenshiJS/builtin/organization/validations/OrganizationValidations';
import { fakeResponse } from '../support/http';

/*
    The API speaks English only: `info` is for developers and every error carries a stable code. A rule says
    data.reason; a validation says data.errors [{ field, code, params? }] (see tenshi/errors/FieldErrors.ts).
*/

class DemoError extends RuleError<'invalid' | 'busy'> {}
const demoInvalid = invalidFactory(message => new DemoError('invalid', message));

describe('the stable codes of the validation errors', () => {
    it('a field error leaves the params out when there are none, and the code list is closed', () => {
        expect(fieldError('name', 'required')).toEqual({ field: 'name', code: 'required' });
        expect(fieldError('name', 'too_long', { max: 150 })).toEqual({ field: 'name', code: 'too_long', params: { max: 150 } });
        expect(fieldError('name', 'invalid', {})).toEqual({ field: 'name', code: 'invalid' });
        expect([...FIELD_ERROR_CODES]).toEqual(['required', 'invalid', 'too_long', 'too_short', 'not_found', 'out_of_range', 'format', 'duplicate']);
        expect(requiredFields(['a', 'b'])).toEqual([{ field: 'a', code: 'required' }, { field: 'b', code: 'required' }]);
    });

    it('a RuleError carries them and the answer puts them in data.errors (with the reason when the rule has one)', async () => {
        const error = demoInvalid('email', 'format', 'email must be valid');
        expect(fieldErrorsOf(error)).toEqual([{ field: 'email', code: 'format' }]);
        expect(fieldErrorsOf(new Error('x'))).toEqual([]);

        const sent: any[] = [];
        const httpExec: any = { dynamicErrorMessageDirectly: (...args: any[]) => { sent.push(args); return 'direct'; }, messageOf: (key: string) => key };
        const plain: RuleTable = { errorClass: DemoError, codes: {}, otherwise: '400' };
        await answerRuleError(httpExec, error, plain);
        const reason: RuleTable = { errorClass: DemoError, codes: {}, otherwise: { status: '400', key: 'REQUIRED_FIELDS', reason: 'invalid' } };
        await answerRuleError(httpExec, error, reason);
        await answerRuleError(httpExec, new DemoError('busy', 'busy'), plain);
        expect(sent).toEqual([
            ['400', 'email must be valid', { errors: [{ field: 'email', code: 'format' }] }],
            ['400', 'REQUIRED_FIELDS', { reason: 'invalid', errors: [{ field: 'email', code: 'format' }] }],
            ['400', 'busy'],
        ]);
    });

    it('the forms of an answer: a function, a status with a key (with the codes or without), a logged one, and a general error when no table knows the error', async () => {
        const logs = jest.spyOn(require('@TenshiJS/utils/logsUtils'), 'insertLogBackend').mockResolvedValue(undefined);
        try {
            const sent: any[] = [];
            const httpExec: any = {
                dynamicErrorMessageDirectly: (...args: any[]) => { sent.push(['direct', ...args]); return 'direct'; },
                dynamicError: (...args: any[]) => { sent.push(['plain', ...args]); return 'plain'; },
                generalError: (...args: any[]) => { sent.push(['general', ...args.slice(1)]); return 'general'; },
                messageOf: (key: string) => key,
            };
            const withCodes = demoInvalid('email', 'format', 'email must be valid');
            const busy = new DemoError('busy', 'busy');
            const table = (otherwise: RuleTable['otherwise'], codes: RuleTable['codes'] = {}): RuleTable => ({ errorClass: DemoError, codes, otherwise });

            // A function decides everything
            expect(await answerRuleError(httpExec, busy, table((error, exec) => exec.dynamicError('409', 'BUSY') as any))).toBe('plain');
            // A status and a key: with the stable codes when the error has them, plain when it has none; the code of the error picks the answer
            expect(await answerRuleError(httpExec, withCodes, table({ status: '400', key: 'REQUIRED_FIELDS' }))).toBe('direct');
            expect(await answerRuleError(httpExec, busy, table({ status: '400', key: 'REQUIRED_FIELDS' }, { busy: { status: '409', key: 'CONFLICT' } }))).toBe('plain');
            // A string answer with the stable codes
            expect(await answerRuleError(httpExec, withCodes, table('400'))).toBe('direct');
            // log: true writes the message in the server log first
            await answerRuleError(httpExec, busy, table({ status: 'CONFLICT', key: 'CONFLICT', log: true }), { method: 'add', controller: 'DemoController' });
            await answerRuleError(httpExec, busy, table({ status: 'no-such-status', key: 'CONFLICT', log: true }));
            expect(logs).toHaveBeenCalledTimes(2);
            expect(logs.mock.calls[0].slice(0, 4)).toEqual(['add', 'DemoController', 'busy', 409]);
            expect(logs.mock.calls[1].slice(0, 4)).toEqual(['', '', 'busy', 500]);
            // Nobody knows the error: the general error (a reference), or null for the plain call
            expect(await answerRuleError(httpExec, new Error('x'), table('400'))).toBeNull();
            expect(await answerRuleErrorOrGeneral(httpExec, new Error('x'), table('400'), { userId: 'u1' })).toBe('general');
            expect(await answerRuleErrorOrGeneral(httpExec, busy, [table('400')])).toBe('direct');
        } finally {
            logs.mockRestore();
        }
    });

    it('the validators of the modules say the field and the code', () => {
        const codeOf = (run: () => unknown) => { try { run(); } catch (error) { return fieldErrorsOf(error); } return []; };
        expect(codeOf(() => parseOrganizationName(undefined))).toEqual([{ field: 'name', code: 'required' }]);
        expect(codeOf(() => parseOrganizationName('x'.repeat(151)))).toEqual([{ field: 'name', code: 'too_long', params: { max: 150 } }]);
        expect(codeOf(() => parseRoleInput({ name: 'A', level: 20 }, true))).toEqual([{ field: 'code', code: 'required' }]);
        expect(codeOf(() => parseRoleInput({ code: 'a', name: 'A', level: 100 }, true))).toEqual([{ field: 'level', code: 'out_of_range', params: { min: 1, max: 99 } }]);
        expect(codeOf(() => parseRoleAssignment({}))).toEqual([{ field: 'role_code', code: 'required' }]);
        expect(codeOf(() => parsePlanBody({ name: 'N' }, true))).toEqual([{ field: 'code', code: 'required' }]);
        expect(codeOf(() => parsePlanBody({ code: 'ok', name: 'N', sort_order: 'x' }, true))).toEqual([{ field: 'sort_order', code: 'out_of_range', params: { min: -1000000, max: 1000000 } }]);
    });

    it('a route that requires fields answers which ones are missing', () => {
        const res: any = fakeResponse();
        const validation = new Validations({} as any, new HttpAction(res));
        expect(validation.validateRequiredFields(['a', undefined as any, undefined as any], ['name', 'email', 'password'])).toBe(false);
        expect(res.statusCode).toBe(400);
        expect(res.body.data).toEqual({ errors: [{ field: 'email', code: 'required' }, { field: 'password', code: 'required' }] });
        expect(requiredNamesOf((req: any) => [req.body.first_name, req.query.page])).toEqual(['first_name', 'page']);
        // A value that is not a field of the request has no name (never a made-up one)
        expect(requiredNamesOf((req: any) => [req.body.email, req.body[Symbol.iterator], 42, null])).toEqual(['email', '', '', '']);
    });

    it('HttpAction.validationError and paramsError carry them', () => {
        const res: any = fakeResponse();
        new HttpAction(res).validationError('REQUIRED_FIELDS', requiredFields(['code']));
        expect(res.body.data).toEqual({ errors: [{ field: 'code', code: 'required' }] });
        const params: any = fakeResponse();
        new HttpAction(params).paramsError();
        expect(params.body.data).toEqual({ errors: [{ field: 'id', code: 'required' }] });
        const plain: any = fakeResponse();
        new HttpAction(plain).validationError('REQUIRED_FIELDS');
        expect(plain.body.data).toBeNull();
    });
});

describe('the messages of the API are English only', () => {
    const DIR = path.resolve(__dirname, '../../tenshi/data/json');

    it('there is no Spanish file of messages: info is for developers', () => {
        expect(fs.existsSync(path.join(DIR, 'messages.es.json'))).toBe(false);
        const res: any = fakeResponse();
        res.req = { headers: { 'accept-language': 'es-CR' } };
        new HttpAction(res).successAction(null, 'ORGANIZATION_CLOSED');
        expect(res.body.info).toBe(getMessage('ORGANIZATION_CLOSED'));
        expect(res.body.info).toMatch(/^Organization closed/);
    });

    it('an error never changes with the language of the request, in any of the five languages (2.1s)', () => {
        const answer = (language: string | null): any => {
            const res: any = fakeResponse();
            res.req = { headers: language === null ? {} : { 'accept-language': language } };
            new HttpAction(res).validationError('REQUIRED_FIELDS', [fieldError('email', 'required')]);
            return res.body;
        };
        const reference = answer(null);
        expect(JSON.stringify(reference)).toMatch(/required/i);
        for (const language of ['en', 'es-CR', 'pt-BR', 'zh-CN', 'ja-JP,ja;q=0.9', 'fr']) expect(answer(language)).toEqual(reference);
    });

    it('the emails and the notices never show the name of a field or a column to the person', () => {
        const FIELD = /\b(?:[a-z]+_(?:id|code|at|date|count|type|status|name|url)|first_name|last_name|user_name|role_code|price_id|plan_id|organization_id|tenant_id)\b/;
        const dir = path.join(DIR, 'emailMessages');
        for (const file of fs.readdirSync(dir)) {
            const content = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
            const walk = (value: unknown, where: string): void => {
                if (typeof value === 'string') {
                    // {{variables}} are filled with values; what the person reads is the text around them
                    const text = value.replace(/\{\{[^}]*\}\}/g, '').replace(/https?:\/\/\S+/g, '');
                    expect({ file, where, text: FIELD.test(text) ? text : '' }).toEqual({ file, where, text: '' });
                } else if (value !== null && typeof value === 'object') {
                    for (const [key, item] of Object.entries(value)) walk(item, `${where}.${key}`);
                }
            };
            walk(content, '$');
        }
    });
});
