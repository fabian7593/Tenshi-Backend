import fs from 'fs';
import os from 'os';
import path from 'path';
import ConfigManager, { normalizeConfig, normalizePasswordPolicy } from '@TenshiJS/config/ConfigManager';
import { passwordProblem } from '@TenshiJS/helpers/CredentialRules';
import {
    PasswordPolicy, PASSWORD_RULES, PasswordRule, customPasswordRule, frameworkMessage, subjectOfBody, answerPasswordPolicy,
} from '@TenshiJS/security/PasswordPolicy';
import {
    BLOCKLIST_MAX_BYTES, blocklistFileProblem, blocklistForms, blocksCommonPasswords, clearPasswordBlocklistCache,
    isInBlocklistFile, registerPasswordBlocklist,
} from '@TenshiJS/security/PasswordBlocklist';
import { ConstStatusJson } from '@TenshiJS/consts/Const';

/*
    The password policy (AUTH.PASSWORD_POLICY): every rule, Unicode, the name of the person, the file of forbidden
    passwords (its normalization, a missing file), a list a project registers, and the rule of a regex.json.
*/

const running = ConfigManager.getInstance().getConfig();
const withPolicy = (policy: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    normalizeConfig({ AUTH: { PASSWORD_POLICY: policy }, ...extra } as any);
const defaults = withPolicy({});

describe('PasswordPolicy rules', () => {
    it('has the codes in the order the errors list them', () => {
        expect([...PASSWORD_RULES]).toEqual([
            'too_short', 'too_long', 'missing_lowercase', 'missing_uppercase', 'missing_digit', 'missing_symbol',
            'contains_personal_info', 'common_password', 'custom_rule',
        ]);
    });

    it.each([
        'Abc12345-', 'Ñandú2026?', 'frase Larga 9!', 'Aa1_aaaa', 'Aa1+aaaa', 'Aa1~aaaa', 'Aa1€aaaa', 'Aa1¡aaaa',
        'aB3.cdefgh', 'Passw0rd=', 'Pässwört9?', 'A1b' + '-'.repeat(5), 'Ab1!' + 'x'.repeat(124),
    ])('accepts %s', async (value) => {
        expect(await PasswordPolicy.check(value, {}, defaults)).toEqual([]);
        expect(passwordProblem(value, defaults)).toBeNull();
    });

    it.each<[string, string, PasswordRule[]]>([
        ['too short', 'Ab1-xyz', ['too_short']],
        ['too long (129 characters)', 'Ab1!' + 'x'.repeat(125), ['too_long']],
        ['without lower case', 'ABCDEFG1-', ['missing_lowercase']],
        ['without upper case', 'abcdefg1-', ['missing_uppercase']],
        ['without a number', 'Abcdefgh-', ['missing_digit']],
        ['without a symbol', 'Abcdefg12', ['missing_symbol']],
        ['only spaces as symbols', 'Abc 12345 xyz', ['missing_symbol']],
        ['everything missing, in order', '', ['too_short', 'missing_lowercase', 'missing_uppercase', 'missing_digit', 'missing_symbol']],
        ['a few at once', 'abc', ['too_short', 'missing_uppercase', 'missing_digit', 'missing_symbol']],
    ])('refuses %s', async (_name, value, expected) => {
        expect(await PasswordPolicy.check(value, {}, defaults)).toEqual(expected);
        expect(passwordProblem(value, defaults)).not.toBeNull();
    });

    it('counts characters of any alphabet, not UTF-16 units', async () => {
        expect(await PasswordPolicy.check('Ab1!' + '𒁳'.repeat(124), {}, defaults)).toEqual([]);
        expect(await PasswordPolicy.check('Ab1!' + '𒁳'.repeat(125), {}, defaults)).toEqual(['too_long']);
    });

    it('treats a decomposed accent as part of its letter, not as a symbol', async () => {
        expect(await PasswordPolicy.check('Abcdefg1' + 'é', {}, defaults)).toEqual(['missing_symbol']);
    });

    it('applies the switches and the limits of the configuration', async () => {
        const relaxed = withPolicy({ MIN_LENGTH: 12, REQUIRE_LOWERCASE: false, REQUIRE_UPPERCASE: false, REQUIRE_DIGIT: false, REQUIRE_SYMBOL: false });
        expect(await PasswordPolicy.check('correct horse battery', {}, relaxed)).toEqual([]);
        expect(await PasswordPolicy.check('short phrase', {}, relaxed)).toEqual([]);
        expect(await PasswordPolicy.check('short one', {}, relaxed)).toEqual(['too_short']);
        const strict = withPolicy({ MAX_LENGTH: 64 });
        expect(await PasswordPolicy.check('Ab1!' + 'x'.repeat(61), {}, strict)).toEqual(['too_long']);
    });

    it('never repeats the password in what config check and setup say', () => {
        const reason = passwordProblem('secretvalue', defaults)!;
        expect(reason).toContain('uppercase letter');
        expect(reason).not.toContain('secretvalue');
        expect(passwordProblem(12345, defaults)).toBe('it is not a text');
    });

    it('treats a value that is not a text as text (the required fields rule says when it is missing)', async () => {
        expect(await PasswordPolicy.check(undefined, {}, defaults)).toContain('too_short');
        expect(await PasswordPolicy.check(12345678, {}, defaults)).toContain('missing_lowercase');
    });
});

describe('contains_personal_info', () => {
    const subject = { email: 'Maria.Lopez@example.com', firstName: 'María José', lastName: 'Pérez-Soto' };

    it.each([
        ['the part of the email before the @, in any case', 'XX-MARIA.lopez-9a'],
        ['a part of the first name', 'Xx-josé-123a'],
        ['a part of the last name', 'Xx-pérez-123a'],
        ['the second part of a compound last name', 'XXsoto-123a'],
    ])('refuses a password with %s', async (_name, password) => {
        expect(await PasswordPolicy.check(password, subject, defaults)).toContain('contains_personal_info');
    });

    it('does not mind the Unicode form of the letters', async () => {
        // "é" as one character in the name and as e + accent in the password
        expect(await PasswordPolicy.check('Xx-josé-123a', { firstName: 'josé' }, defaults)).toContain('contains_personal_info');
    });

    it('ignores parts shorter than 4 characters, the domain, and a missing subject', async () => {
        expect(await PasswordPolicy.check('Xx-ana-lu-123', { firstName: 'Ana Lu' }, defaults)).toEqual([]);
        expect(await PasswordPolicy.check('Xx-example.com-1', subject, defaults)).toEqual([]);
        expect(await PasswordPolicy.check('Xx-abc-1234', { email: 'abc@example.com' }, defaults)).toEqual([]);
        expect(await PasswordPolicy.check('Xx-maria-1234', {}, defaults)).toEqual([]);
        expect(await PasswordPolicy.check('Xx-maria-1234', { email: null, firstName: undefined, lastName: null }, defaults)).toEqual([]);
        expect(await PasswordPolicy.check('Xx-nobody-1234', { email: 'not-an-email', firstName: 42 as any }, defaults)).toEqual([]);
    });

    it('can be turned off', async () => {
        const off = withPolicy({ BLOCK_PERSONAL_INFO: false });
        expect(await PasswordPolicy.check('Xx-maria-1234', subject, off)).toEqual([]);
    });

    it('reads the subject of a request body', () => {
        expect(subjectOfBody({ email: 'a@example.com', first_name: 'Ann', last_name: 'Lee' })).toEqual({ email: 'a@example.com', firstName: 'Ann', lastName: 'Lee' });
        expect(subjectOfBody(undefined)).toEqual({ email: undefined, firstName: undefined, lastName: undefined });
    });
});

describe('the list of forbidden passwords', () => {
    let folder: string;
    let listFile: string;
    const configWith = (file: string | null) => withPolicy({ BLOCKLIST_FILE: file });

    beforeAll(() => {
        folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-blocklist-'));
        listFile = path.join(folder, 'list.txt');
        fs.writeFileSync(listFile, ['# a comment', '', '  Password  ', 'qwerty123', 'ñandú', '\r', '#password2'].join('\r\n'));
    });
    afterAll(() => {
        fs.rmSync(folder, { recursive: true, force: true });
        registerPasswordBlocklist(null);
        clearPasswordBlocklistCache();
    });
    beforeEach(() => {
        clearPasswordBlocklistCache();
        registerPasswordBlocklist(null);
    });

    it('lists the forms of a password that are looked up', () => {
        expect(blocklistForms('Password123!')).toEqual(['password123!', 'password123', 'password']);
        expect(blocklistForms('Password')).toEqual(['password']);
        expect(blocklistForms('123456')).toEqual(['123456']);
        expect(blocklistForms('!!!')).toEqual(['!!!']);
    });

    it('refuses a password of the list, in any case, with or without digits and symbols at the end', async () => {
        const config = configWith(listFile);
        for (const password of ['password', 'PASSWORD', 'Password1', 'Password123!', 'password!!', 'Qwerty123', 'Qwerty123!?', 'Ñandú', 'ñandú99']) {
            expect(isInBlocklistFile(password, config)).toBe(true);
        }
        // A strong password that merely starts with a word of the list is fine
        for (const password of ['Passwords-and-more-1', 'qwerty-123', 'Xpassword1!', '#password2']) {
            expect(isInBlocklistFile(password, config)).toBe(false);
        }
        expect(await PasswordPolicy.check('Password123!', {}, config)).toEqual(['common_password']);
        expect(await PasswordPolicy.check('Xk3!-purple-engine', {}, config)).toEqual([]);
    });

    it('does nothing without a file, and says whether there is a list', () => {
        const none = configWith(null);
        expect(isInBlocklistFile('password', none)).toBe(false);
        expect(blocklistFileProblem(none)).toBeNull();
        expect(blocksCommonPasswords(none)).toBe(false);
        expect(blocksCommonPasswords(configWith(listFile))).toBe(true);
        registerPasswordBlocklist({ isBlocked: async () => false });
        expect(blocksCommonPasswords(none)).toBe(true);
    });

    it('describes the policy without the list', () => {
        const view = PasswordPolicy.describe(configWith(listFile));
        expect(view).toEqual({
            min_length: 8, max_length: 128, require_lowercase: true, require_uppercase: true, require_digit: true,
            require_symbol: true, blocks_personal_info: true, blocks_common_passwords: true,
        });
        expect(JSON.stringify(view)).not.toContain('qwerty');
        expect(PasswordPolicy.describe(configWith(null)).blocks_common_passwords).toBe(false);
        expect(PasswordPolicy.describe().min_length).toBe(running.AUTH.PASSWORD_POLICY.MIN_LENGTH);
    });

    it('reads the file once, until the cache is cleared (the hot reload)', () => {
        const file = path.join(folder, 'changing.txt');
        fs.writeFileSync(file, 'firstword\n');
        const config = configWith(file);
        expect(isInBlocklistFile('firstword', config)).toBe(true);
        fs.writeFileSync(file, 'secondword\n');
        expect(isInBlocklistFile('secondword', config)).toBe(false);
        clearPasswordBlocklistCache();
        expect(isInBlocklistFile('secondword', config)).toBe(true);
        expect(isInBlocklistFile('firstword', config)).toBe(false);
    });

    it('reports a missing, unreadable or too big file by name only', () => {
        const missing = configWith(path.join(folder, 'no-such-file.txt'));
        expect(blocklistFileProblem(missing)).toBe('AUTH.PASSWORD_POLICY.BLOCKLIST_FILE does not exist');
        expect(blocklistFileProblem(configWith(folder))).toBe('AUTH.PASSWORD_POLICY.BLOCKLIST_FILE is not a file');
        const big = path.join(folder, 'big.txt');
        fs.writeFileSync(big, '');
        fs.truncateSync(big, BLOCKLIST_MAX_BYTES + 1);
        expect(blocklistFileProblem(configWith(big))).toBe('AUTH.PASSWORD_POLICY.BLOCKLIST_FILE is bigger than 20 MB');
        const spy = jest.spyOn(fs, 'accessSync').mockImplementation(() => { throw Object.assign(new Error('no'), { code: 'EACCES' }); });
        try {
            expect(blocklistFileProblem(configWith(listFile))).toBe('AUTH.PASSWORD_POLICY.BLOCKLIST_FILE cannot be read');
        } finally {
            spy.mockRestore();
        }
        expect(JSON.stringify([blocklistFileProblem(missing)])).not.toContain(folder.replace(/\\/g, '\\\\'));
    });

    it('turns the list off (and logs it) when the file disappears after the start', async () => {
        const config = configWith(path.join(folder, 'gone.txt'));
        expect(isInBlocklistFile('password', config)).toBe(false);
        // Asked again: it does not try (or log) again until the configuration changes
        expect(isInBlocklistFile('password', config)).toBe(false);
        expect(await PasswordPolicy.check('Password123!', {}, config)).toEqual([]);
    });

    it('asks the blocklist a project registered, and ignores one that fails', async () => {
        const asked: string[] = [];
        registerPasswordBlocklist({ isBlocked: async (password) => { asked.push(password); return password === 'Leaked-Pass1!'; } });
        expect(await PasswordPolicy.check('Leaked-Pass1!', {}, defaults)).toEqual(['common_password']);
        expect(await PasswordPolicy.check('Fine-Pass-1!', {}, defaults)).toEqual([]);
        expect(asked).toEqual(['Leaked-Pass1!', 'Fine-Pass-1!']);

        registerPasswordBlocklist({ isBlocked: async () => { throw new Error('service down'); } });
        expect(await PasswordPolicy.check('Fine-Pass-1!', {}, defaults)).toEqual([]);
    });

    it('does not ask the project list again when the file already refused the password', async () => {
        const isBlocked = jest.fn(async () => true);
        registerPasswordBlocklist({ isBlocked });
        expect(await PasswordPolicy.check('Password123!', {}, configWith(listFile))).toEqual(['common_password']);
        expect(isBlocked).not.toHaveBeenCalled();
    });
});

describe('the rule of a regex.json (custom_rule)', () => {
    const old20 = { regex: '^(?=.*\\d)(?=.*[!@#$%^&*/])(?=.*[a-z])(?=.*[A-Z]).{8,}$', message: 'old' };

    it('ignores the rule of Tenshi 2.0 and an empty one, keeps the one a project changed', () => {
        expect(customPasswordRule(undefined)).toBeNull();
        expect(customPasswordRule(null)).toBeNull();
        expect(customPasswordRule({ regex: '', message: 'x' })).toBeNull();
        expect(customPasswordRule(old20)).toBeNull();
        const mine = { regex: '^.{20,}$', message: 'Use at least 20 characters' };
        expect(customPasswordRule(mine)).toBe(mine);
    });

    it('adds the rule as custom_rule, after the rest, with the message of the rule', () => {
        const mine = { regex: '^.{20,}$', message: 'Use at least 20 characters' };
        expect(PasswordPolicy.localRules('Abcdefg1-', {}, defaults, mine)).toEqual(['custom_rule']);
        expect(PasswordPolicy.localRules('Abcdefg1-' + 'x'.repeat(11), {}, defaults, mine)).toEqual([]);
        expect(PasswordPolicy.localRules('abc', {}, defaults, mine)).toEqual(['too_short', 'missing_uppercase', 'missing_digit', 'missing_symbol', 'custom_rule']);
        expect(PasswordPolicy.messageOf('custom_rule', defaults, mine)).toBe('Use at least 20 characters');
        // A rule without a message uses the message of messages.json
        expect(PasswordPolicy.messageOf('custom_rule', defaults, { regex: 'x', message: '' })).toBe('The password does not follow the rule of this application');
        expect(PasswordPolicy.messageOf('custom_rule', defaults)).toBe('The password does not follow the rule of this application');
    });
});

describe('the texts', () => {
    it('has one message per rule, with the limits in it', () => {
        const config = withPolicy({ MIN_LENGTH: 14, MAX_LENGTH: 200 });
        for (const rule of PASSWORD_RULES) {
            expect(PasswordPolicy.messageOf(rule, config)).not.toMatch(/^PASSWORD_RULE_|\{min\}|\{max\}/);
            expect(PasswordPolicy.messageOf(rule, config, null, frameworkMessage)).not.toMatch(/^PASSWORD_RULE_/);
        }
        expect(PasswordPolicy.messageOf('too_short', config)).toBe('The password needs at least 14 characters');
        expect(PasswordPolicy.messageOf('too_long', config)).toBe('The password can have at most 200 characters');
        expect(PasswordPolicy.messageOfAll(['too_short', 'missing_digit'], config)).toBe('The password needs at least 14 characters. The password needs a number');
        expect(frameworkMessage('NO_SUCH_KEY')).toBe('NO_SUCH_KEY');
    });

    it('answers the 400 envelope with the codes', () => {
        const sent: any[] = [];
        const http: any = { dynamicErrorMessageDirectly: (...args: any[]) => { sent.push(args); return 'sent'; } };
        expect(answerPasswordPolicy(http, ['too_short'])).toBe('sent');
        expect(sent[0][0]).toBe(ConstStatusJson.REGEX);
        expect(sent[0][2]).toEqual({ field: 'password', rules: ['too_short'] });
    });
});

describe('AUTH.PASSWORD_POLICY in the configuration', () => {
    it('has the defaults of the brief', () => {
        expect(normalizePasswordPolicy(undefined)).toEqual({
            MIN_LENGTH: 8, MAX_LENGTH: 128, REQUIRE_LOWERCASE: true, REQUIRE_UPPERCASE: true, REQUIRE_DIGIT: true,
            REQUIRE_SYMBOL: true, BLOCK_PERSONAL_INFO: true, BLOCKLIST_FILE: null,
        });
        expect(running.AUTH.PASSWORD_POLICY.MIN_LENGTH).toBeGreaterThanOrEqual(8);
    });

    it('keeps the numbers inside their limits and understands texts of environment variables', () => {
        expect(normalizePasswordPolicy({ MIN_LENGTH: 3, MAX_LENGTH: 5000 })).toMatchObject({ MIN_LENGTH: 8, MAX_LENGTH: 1024 });
        expect(normalizePasswordPolicy({ MIN_LENGTH: 100, MAX_LENGTH: 10 })).toMatchObject({ MIN_LENGTH: 64, MAX_LENGTH: 64 });
        expect(normalizePasswordPolicy({ MIN_LENGTH: '14.7', MAX_LENGTH: '256' })).toMatchObject({ MIN_LENGTH: 14, MAX_LENGTH: 256 });
        expect(normalizePasswordPolicy({ MIN_LENGTH: 'abc', MAX_LENGTH: null })).toMatchObject({ MIN_LENGTH: 8, MAX_LENGTH: 128 });
        expect(normalizePasswordPolicy({ REQUIRE_SYMBOL: 'false', BLOCK_PERSONAL_INFO: 'no', REQUIRE_DIGIT: 0 })).toMatchObject({ REQUIRE_SYMBOL: false, BLOCK_PERSONAL_INFO: false, REQUIRE_DIGIT: false });
        expect(normalizePasswordPolicy({ BLOCKLIST_FILE: '  ' }).BLOCKLIST_FILE).toBeNull();
        expect(normalizePasswordPolicy({ BLOCKLIST_FILE: 42 }).BLOCKLIST_FILE).toBeNull();
        expect(normalizePasswordPolicy({ BLOCKLIST_FILE: ' ./list.txt ' }).BLOCKLIST_FILE).toBe('./list.txt');
    });

    it('serves /auth/password-policy publicly (the route is added to configurations written before 2.1)', () => {
        const old = normalizeConfig({ HTTP_REQUEST: { REQUEST_WITHOUT_JWT: ['/auth/login'], REQUEST_WITHOUT_API_KEY: [] } } as any);
        expect(old.HTTP_REQUEST.REQUEST_WITHOUT_JWT).toContain('/auth/password-policy');
        expect(old.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY).not.toContain('/auth/password-policy');
    });
});
