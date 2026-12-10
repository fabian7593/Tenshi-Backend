import ConfigManager, { AppConfig } from '@TenshiJS/config/ConfigManager';
import { CustomDomainProblem, checkCustomDomain, domainRecords, hostnameOf, isDomainTarget, ownDomainsOf, verifyRecordName } from '@TenshiJS/tenancy/CustomDomain';
import { tenancyProblems } from '@TenshiJS/tenancy/Tenancy';
import { DomainResolver, checkDomainRecords, domainResolver, setDomainResolverForTests } from '@TenshiJS/builtin/organization/services/DomainDns';
import { parseCustomDomain } from '@TenshiJS/builtin/organization/validations/OrganizationBrandingValidations';
import { domainFailedNotice, domainRecoveredNotice, CUSTOM_DOMAIN_NOTICES } from '@TenshiJS/builtin/notification/subscribers/CustomDomainNotices';
import { companyLink, inAppUrl } from '@TenshiJS/services/EmailServices/EmailLinks';
import { fieldErrorsOf } from '@TenshiJS/errors/FieldErrors';

/*
    2.1q (ADR 0032), the custom domain of a company without a database or a network: which names are accepted, what the DNS check says (with a
    made-up resolver: no real name is ever asked), the start rules of its switches, the notices and the links.
*/

const OWN = ['mysaas.com'];

describe('checkCustomDomain: the name of a custom domain', () => {
    const domainOf = (value: unknown, own: string[] = OWN) => {
        const checked = checkCustomDomain(value, own);
        return checked.ok ? checked.domain : `no: ${checked.problem}`;
    };

    it('accepts a subdomain and keeps it in lower case, with no scheme, final dot or slash', () => {
        expect(domainOf('app.acme.com')).toBe('app.acme.com');
        expect(domainOf('  App.Acme.COM. ')).toBe('app.acme.com');
        expect(domainOf('https://app.acme.com/')).toBe('app.acme.com');
        expect(domainOf('portal.clients.acme.co.uk')).toBe('portal.clients.acme.co.uk');
        expect(domainOf('a-1.acme.io')).toBe('a-1.acme.io');
    });

    it('keeps a name with letters outside English in Punycode', () => {
        expect(domainOf('app.peluquería.com')).toBe('app.xn--peluquera-n5a.com');
        expect(domainOf('アプリ.会社.jp')).toMatch(/^xn--[a-z0-9-]+\.xn--[a-z0-9-]+\.jp$/);
        // The Punycode of the same name is the same name
        expect(domainOf('app.xn--peluquera-n5a.com')).toBe('app.xn--peluquera-n5a.com');
    });

    it.each<[unknown, CustomDomainProblem]>([
        [undefined, 'required'], ['', 'required'], ['   ', 'required'], [42, 'required'],
        ['acme.com', 'root_domain'], ['acme.co.uk', 'root_domain'], ['acme.com.br', 'root_domain'],
        ['com', 'root_domain'], ['acme', 'root_domain'],
        ['localhost', 'reserved_name'], ['app.localhost', 'reserved_name'], ['app.acme.local', 'reserved_name'], ['app.acme.test', 'reserved_name'], ['app.acme.internal', 'reserved_name'],
        ['192.168.0.1', 'ip_address'], ['0x7f.1', 'ip_address'], ['999.1.1.1', 'ip_address'], ['[::1]', 'ip_address'], ['2001:db8::1', 'ip_address'],
        ['app.acme.com:8080', 'format'], ['https://app.acme.com/login', 'format'], ['user@app.acme.com', 'format'], ['app acme.com', 'format'], ['*.acme.com', 'format'],
        ['app..acme.com', 'format'], ['-app.acme.com', 'format'], ['app-.acme.com', 'format'], ['my_app.acme.com', 'format'], [`${'a'.repeat(64)}.acme.com`, 'format'],
        ['mysaas.com', 'own_domain'], ['app.mysaas.com', 'own_domain'], ['deep.app.mysaas.com', 'own_domain'], ['APP.MySaaS.com', 'own_domain'],
        [`${'a.'.repeat(130)}acme.com`, 'too_long'], ['x'.repeat(5000), 'too_long'],
    ])('refuses %p: %s', (value, problem) => {
        expect(checkCustomDomain(value, OWN)).toEqual({ ok: false, problem });
    });

    it('a name that only ends like the one of the SaaS is of somebody else', () => {
        expect(domainOf('app.notmysaas.com')).toBe('app.notmysaas.com');
    });

    it('leaves room for its TXT record: 238 characters at most', () => {
        const label = 'a'.repeat(59);
        const fits = `${label}.${label}.${label}.${'b'.repeat(49)}.acme.com`;
        expect(fits.length).toBe(238);
        expect(domainOf(fits)).toBe(fits);
        expect(verifyRecordName(fits).length).toBe(253);
        expect(domainOf(`b${fits}`)).toBe('no: too_long');
    });
});

describe('the names of the SaaS', () => {
    it('come from its addresses: the registered domain, so every subdomain of it', () => {
        expect(ownDomainsOf(['https://app.mysaas.com', 'https://api.mysaas.com:8443/v1', 'domains.mysaas.com'])).toEqual(['mysaas.com']);
        expect(ownDomainsOf(['https://app.mysaas.co.uk'])).toEqual(['mysaas.co.uk']);
    });

    it('a development address adds nothing', () => {
        expect(ownDomainsOf(['http://localhost:3000', 'http://127.0.0.1:3001', '', null, undefined])).toEqual([]);
    });

    it('hostnameOf reads the host of an address or of a Host header', () => {
        expect(hostnameOf('https://App.Acme.com:443/x?y#z')).toBe('app.acme.com');
        expect(hostnameOf('app.acme.com:8080')).toBe('app.acme.com');
        expect(hostnameOf('app.acme.com.')).toBe('app.acme.com');
        expect(hostnameOf(null)).toBe('');
    });
});

describe('parseCustomDomain: the body of PUT /organization/branding/domain', () => {
    const errorOf = (body: unknown) => {
        try { parseCustomDomain(body, OWN); } catch (error) { return fieldErrorsOf(error); }
        return null;
    };

    it('answers the domain as it is stored', () => {
        expect(parseCustomDomain({ domain: 'App.Acme.com' }, OWN)).toBe('app.acme.com');
    });

    it('a mistake has a stable code and the reason', () => {
        expect(errorOf(null)).toEqual([{ field: 'domain', code: 'required' }]);
        expect(errorOf({ domain: 'acme.com' })).toEqual([{ field: 'domain', code: 'invalid', params: { reason: 'root_domain' } }]);
        expect(errorOf({ domain: 'app.mysaas.com' })).toEqual([{ field: 'domain', code: 'invalid', params: { reason: 'own_domain' } }]);
        expect(errorOf({ domain: '10.0.0.1' })).toEqual([{ field: 'domain', code: 'invalid', params: { reason: 'ip_address' } }]);
        expect(errorOf({ domain: 'app.local' })).toEqual([{ field: 'domain', code: 'invalid', params: { reason: 'reserved_name' } }]);
        expect(errorOf({ domain: 'a b' })).toEqual([{ field: 'domain', code: 'format' }]);
        expect(errorOf({ domain: 'x'.repeat(2000) })).toEqual([{ field: 'domain', code: 'too_long', params: { max: 238 } }]);
    });
});

describe('checkDomainRecords: what the DNS says (a made-up resolver)', () => {
    const DOMAIN = 'app.acme.com';
    const TOKEN = '5f2c9e0b7a6d4c3e8f1a2b3c4d5e6f70';
    const TARGET = 'domains.mysaas.com';
    const dnsError = (code: string) => Object.assign(new Error(`queryTxt ${code} secret.internal.server`), { code });
    const resolver = (txt: string[][] | Error, cname: string[] | Error = [TARGET]): DomainResolver & { asked: string[] } => {
        const asked: string[] = [];
        const answer = async <T>(name: string, value: T | Error): Promise<T> => {
            asked.push(name);
            if (value instanceof Error) throw value;
            return value;
        };
        return { asked, resolveTxt: name => answer(`TXT ${name}`, txt), resolveCname: name => answer(`CNAME ${name}`, cname) };
    };
    const check = (fake: DomainResolver) => checkDomainRecords(DOMAIN, TOKEN, TARGET, fake);

    it('the right TXT proves the domain; it asks only the two records of the domain', async () => {
        const fake = resolver([[TOKEN]]);
        const { txt, cname } = await check(fake);
        expect(txt).toEqual({ result: 'ok', name: '_tenshi-verify.app.acme.com', expected: TOKEN, found: [TOKEN] });
        expect(cname).toEqual({ result: 'ok', name: DOMAIN, expected: TARGET, found: [TARGET] });
        expect(fake.asked.sort()).toEqual(['CNAME app.acme.com', 'TXT _tenshi-verify.app.acme.com']);
    });

    it('joins the chunks of a long record and looks among every value', async () => {
        expect((await check(resolver([['v=spf1 -all'], [TOKEN.slice(0, 10), TOKEN.slice(10)]]))).txt.result).toBe('ok');
        // The sixth value is not shown, but it counts
        const many = await check(resolver([['1'], ['2'], ['3'], ['4'], ['5'], [TOKEN]]));
        expect(many.txt).toMatchObject({ result: 'ok', found: ['1', '2', '3', '4', '5'] });
    });

    it('a company without a token proves nothing, not even with an empty record', async () => {
        expect((await checkDomainRecords(DOMAIN, '', TARGET, resolver([['']]))).txt.result).toBe('different');
    });

    it('a missing record, another value and a DNS that does not answer are three different things, with no raw error', async () => {
        for (const code of ['ENOTFOUND', 'ENODATA']) {
            expect((await check(resolver(dnsError(code)))).txt).toEqual({ result: 'missing', name: '_tenshi-verify.app.acme.com', expected: TOKEN, found: [] });
        }
        expect((await check(resolver([]))).txt.result).toBe('missing');
        const different = await check(resolver([['x'.repeat(400)]]));
        expect(different.txt).toMatchObject({ result: 'different', found: ['x'.repeat(255)] });
        for (const code of ['ESERVFAIL', 'ETIMEOUT', 'ECONNREFUSED']) {
            const result = await check(resolver(dnsError(code)));
            expect(result.txt).toMatchObject({ result: 'unavailable', found: [] });
            expect(JSON.stringify(result)).not.toContain(code);
            expect(JSON.stringify(result)).not.toContain('secret');
        }
    });

    it('the CNAME only informs: hidden by a proxy or pointing to another place, the proof is still right', async () => {
        const hidden = await check(resolver([[TOKEN]], dnsError('ENODATA')));
        expect([hidden.txt.result, hidden.cname.result]).toEqual(['ok', 'missing']);
        const other = await check(resolver([[TOKEN]], ['Other.example.com.']));
        expect(other.cname).toMatchObject({ result: 'different', found: ['Other.example.com.'] });
        expect((await check(resolver([[TOKEN]], ['Domains.MySaaS.com.']))).cname.result).toBe('ok');
    });

    it('the tests can put their own resolver, and take it out', () => {
        const fake = resolver([[TOKEN]]);
        setDomainResolverForTests(fake);
        expect(domainResolver()).toBe(fake);
        setDomainResolverForTests(null);
        expect(domainResolver()).not.toBe(fake);
    });

    it('the two records of a domain', () => {
        expect(domainRecords(DOMAIN, TOKEN, TARGET)).toEqual([
            { type: 'CNAME', name: 'app.acme.com', value: 'domains.mysaas.com' },
            { type: 'TXT', name: '_tenshi-verify.app.acme.com', value: TOKEN },
        ]);
    });
});

describe('the switches TENANCY.CUSTOM_DOMAINS and CUSTOM_DOMAIN_TARGET (checked at start and on a reload)', () => {
    const base = ConfigManager.getInstance().getConfig();
    const problems = (tenancy: Partial<AppConfig['TENANCY']>) => tenancyProblems({ ...base, TENANCY: { ...base.TENANCY, ...tenancy } });

    it('starts as it comes (off) and with everything it needs', () => {
        expect(problems({})).toEqual([]);
        expect(problems({ CUSTOM_DOMAINS: true, ORG_BRANDING: 'white_label', CUSTOM_DOMAIN_TARGET: 'domains.mysaas.com' })).toEqual([]);
        // A target written before turning it on is fine
        expect(problems({ CUSTOM_DOMAIN_TARGET: 'domains.mysaas.com' })).toEqual([]);
    });

    it('is part of the white label, and needs the name the customers point to', () => {
        expect(problems({ CUSTOM_DOMAINS: true, ORG_BRANDING: 'basic', CUSTOM_DOMAIN_TARGET: 'domains.mysaas.com' })[0]).toContain('white_label');
        expect(problems({ CUSTOM_DOMAINS: true, ORG_BRANDING: 'white_label', CUSTOM_DOMAIN_TARGET: '' })[0]).toContain('CUSTOM_DOMAIN_TARGET');
    });

    it('the target is a host name', () => {
        for (const target of ['https://domains.mysaas.com', 'domains.mysaas.com/x', 'domains', '10.0.0.1', 'a b.com']) {
            expect(problems({ CUSTOM_DOMAIN_TARGET: target })[0]).toContain('must be a host name');
        }
        expect(isDomainTarget('cname.mysaas.com')).toBe(true);
    });
});

describe('the notices of the custom domain', () => {
    it('it stopped working: which domain, the record to put back, that nothing was deleted, and the page to fix it', () => {
        const notice = domainFailedNotice('Acme', 'app.acme.com', 3, 'org-1', 'https://app.mysaas.com/org/brand');
        expect(notice.code).toBe(CUSTOM_DOMAIN_NOTICES.FAILED);
        for (const language of ['en', 'es', 'pt-BR', 'zh-CN', 'ja'] as const) {
            expect(notice.texts[language].subject).toContain('app.acme.com');
            expect(notice.texts[language].subject.length).toBeLessThanOrEqual(100);
            expect(notice.texts[language].message).toContain('_tenshi-verify.app.acme.com');
            expect(notice.texts[language].message).toContain('Acme');
            expect(notice.texts[language].message).not.toMatch(/[{}]/);
        }
        expect(notice.texts.es.message).toContain('durante 3 días seguidos');
        expect(notice.texts.es.message).toContain('No se borró nada');
        expect(notice.button).toEqual({ url: 'https://app.mysaas.com/org/brand', label: expect.objectContaining({ en: 'Open the domain settings' }) });
    });

    it('it works again', () => {
        const notice = domainRecoveredNotice('Acme', 'app.acme.com', 'org-1', '');
        expect(notice.code).toBe(CUSTOM_DOMAIN_NOTICES.RECOVERED);
        expect(notice.texts.en.subject).toBe('The domain app.acme.com works again');
        expect(notice.button).toBeUndefined();
    });
});

describe('the links of a company', () => {
    const company = ConfigManager.getInstance().getConfig().COMPANY;
    const front = company.FRONT_END_HOST;
    beforeEach(() => { company.FRONT_END_HOST = 'https://app.mysaas.com'; });
    afterEach(() => { company.FRONT_END_HOST = front; });

    it('use its custom domain with the same path; with none they stay', () => {
        const link = 'https://app.mysaas.com/accept-invitation/abc%2F1';
        expect(companyLink(link, 'app.acme.com')).toBe('https://app.acme.com/accept-invitation/abc%2F1');
        expect(companyLink(link, null)).toBe(link);
    });

    it('a link that is not of the front end stays as it is', () => {
        expect(companyLink('https://app.mysaas.com.evil.example/x', 'app.acme.com')).toBe('https://app.mysaas.com.evil.example/x');
        expect(inAppUrl('https://app.mysaas.com')).toBe('/');
        expect(inAppUrl('https://app.mysaas.com/billing')).toBe('/billing');
        expect(inAppUrl('https://docs.mysaas.com/x')).toBe('https://docs.mysaas.com/x');
    });
});
