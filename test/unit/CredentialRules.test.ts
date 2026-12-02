import ConfigManager, { normalizeConfig } from '@TenshiJS/config/ConfigManager';
import { ConstRegex } from '@TenshiJS/consts/Const';
import {
    credentialRule, emailMissing, emailProblem, normalizeEmail, normalizeEmailOfBody,
    passwordMaxLength, passwordProblem, superAdminProblems,
} from '@TenshiJS/helpers/CredentialRules';
import { toRegExp } from '@TenshiJS/objects/RegexObject';
import { regexFieldSchema } from '@TenshiJS/openapi/RegexSchema';

const config = ConfigManager.getInstance().getConfig();
const email = toRegExp(credentialRule(ConstRegex.EMAIL_REGEX, config));

describe('EMAIL_REGEX', () => {
    it.each([
        'a@b.co', 'nombre+etiqueta@empresa.com', 'x@xn--80ak6aa92e.com', 'tenshi.user@example.com', "o'brien@example.org",
        'a_b-c{d}@sub.example.co.uk', 'a@example.xn--p1ai', 'UPPER@EXAMPLE.COM', 'a@b-c.example.com',
        `${'a'.repeat(64)}@example.com`, `a@${'b'.repeat(63)}.com`,
    ])('accepts %s', (value) => {
        expect(email.test(value)).toBe(true);
        expect(emailProblem(value, config)).toBeNull();
    });

    it.each([
        ['.a@b.com'], ['a.@b.com'], ['a..b@c.com'], ['a@b'], ['a@-b.com'], ['a@b-.com'], ['a@b..com'], ['a b@c.com'],
        ['a@b.c'], ['a@b.c1'], ['@b.com'], ['a@'], ['a@@b.com'], ['a@b@c.com'], ['plain'], [''],
        [`${'a'.repeat(65)}@example.com`], [`a@${'b'.repeat(64)}.com`],
        [`${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.com`],
        ['a(b)@c.com'], ['ñ@example.com'], ['a@example.-com'],
    ])('refuses %s', (value) => {
        expect(email.test(value)).toBe(false);
        expect(emailProblem(value, config)).not.toBeNull();
    });

    it('refuses the spaces around an email in the pattern itself, and the helper trims them before it checks', () => {
        expect(email.test('a@b.com\n')).toBe(false);
        expect(email.test(' a@b.com')).toBe(false);
        expect(emailProblem(' a@B.com\n', config)).toBeNull();
    });

    it('refuses an email of 255 characters and accepts one of 254', () => {
        const at254 = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(57)}.com`;
        expect(at254.length).toBe(254);
        expect(email.test(at254)).toBe(true);
        const at255 = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(58)}.com`;
        expect(at255.length).toBe(255);
        expect(email.test(at255)).toBe(false);
    });

    it('says what is missing', () => {
        expect(emailMissing('plain')).toEqual(['one @ between the name and the domain']);
        expect(emailMissing('.a@b.com')[0]).toContain('no dot at the start');
        expect(emailMissing(`${'a'.repeat(65)}@b.com`)).toEqual(['at most 64 characters before the @']);
        expect(emailMissing(`a@${'b'.repeat(254)}.com`)).toContain('at most 254 characters');
        expect(emailMissing('a@b')[0]).toContain('a domain like example.com');
        expect(emailProblem(5, config)).toBe('it is not a text');
        expect(emailProblem('plain', config)).not.toContain('plain@');
    });
});

describe('normalizeEmail', () => {
    it('trims and lowers the domain only', () => {
        expect(normalizeEmail('  Name.Last@EXAMPLE.Com \n')).toBe('Name.Last@example.com');
        expect(normalizeEmail('no-at-sign ')).toBe('no-at-sign');
    });

    it('normalizes the email of a body in place, and leaves anything that is not a text', () => {
        const body: any = { email: ' A@B.COM ' };
        normalizeEmailOfBody(body);
        expect(body.email).toBe('A@b.com');
        const other: any = { email: 7 };
        normalizeEmailOfBody(other);
        expect(other.email).toBe(7);
        expect(() => normalizeEmailOfBody(undefined)).not.toThrow();
    });
});

describe('credentialRule and the super administrator', () => {
    it('reads the rule of the file of the configuration, and the framework rule when the file lacks it', () => {
        expect(credentialRule(ConstRegex.EMAIL_REGEX, config).regex).toContain('(?=.{3,254}$)');
        const other = normalizeConfig({ URL_FILES: { REGEX_JSON: './does-not-exist.json' } } as any);
        expect(credentialRule(ConstRegex.EMAIL_REGEX, other).minLength).toBe(3);
    });

    it('names the problems of SUPER_ADMIN without printing the values', () => {
        const admin = (USER_EMAIL: string, PASSWORD: string) => normalizeConfig({ SUPER_ADMIN: { USER_EMAIL, PASSWORD } } as any);
        expect(superAdminProblems(admin('admin@example.com', 'Abcdefg1-'))).toEqual([]);
        // Empty values are not reported here: the setup skips the account
        expect(superAdminProblems(admin('', ''))).toEqual([]);
        const problems = superAdminProblems(admin('not-an-email', 'weakpassword'));
        expect(problems).toHaveLength(2);
        expect(problems[0]).toContain('SUPER_ADMIN.USER_EMAIL');
        expect(problems[1]).toContain('SUPER_ADMIN.PASSWORD');
        expect(problems.join(' ')).not.toContain('weakpassword');
        expect(problems.join(' ')).not.toContain('not-an-email');
        expect(superAdminProblems({ SUPER_ADMIN: undefined } as any)).toEqual([]);
    });

    it('has a login limit that matches the password policy', () => {
        expect(passwordMaxLength(config)).toBe(config.AUTH.PASSWORD_POLICY.MAX_LENGTH);
        expect(passwordMaxLength(normalizeConfig({ AUTH: { PASSWORD_POLICY: { MAX_LENGTH: 256 } } } as any))).toBe(256);
    });

    it('checks the password of SUPER_ADMIN with the policy, the email and the name of the administrator', () => {
        const admin = normalizeConfig({ SUPER_ADMIN: { USER_EMAIL: 'maria.lopez@example.com', PASSWORD: 'Maria.lopez-1', FIRST_NAME: 'Maria', LAST_NAME: 'Lopez' } } as any);
        expect(superAdminProblems(admin).join(' ')).toContain('cannot contain your email or your name');
        expect(passwordProblem('Abcdefg1-', config)).toBeNull();
        expect(passwordProblem(12345, config)).toBe('it is not a text');
    });
});

describe('regexFieldSchema (the contract)', () => {
    it('shows the pattern, the flags and the lengths of a rule', () => {
        // The password is not a rule of regex.json: its schema comes from the password policy
        expect(regexFieldSchema(ConstRegex.PASSWORD_REQUIRED_REGEX)).toEqual({
            type: 'string', pattern: expect.stringContaining('\\p{Ll}'), 'x-pattern-flags': 'u', minLength: 8, maxLength: 128,
        });
        const emailSchema = regexFieldSchema(ConstRegex.EMAIL_REGEX, { type: 'string', format: 'email' });
        expect(emailSchema).toMatchObject({ format: 'email', minLength: 3, maxLength: 254 });
        expect(emailSchema).not.toHaveProperty('x-pattern-flags');
        // A rule without limits or flags only has its pattern; an unknown rule leaves the schema as it is
        expect(regexFieldSchema(ConstRegex.DESCRIPTION_REGEX)).toEqual({ type: 'string', pattern: '^.{0,400}$' });
        expect(regexFieldSchema('NO_SUCH_RULE', { type: 'string' })).toEqual({ type: 'string' });
        expect(regexFieldSchema('NO_SUCH_RULE')).toEqual({ type: 'string' });
    });
});
