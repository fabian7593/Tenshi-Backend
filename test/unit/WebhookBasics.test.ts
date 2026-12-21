/**
 * Outgoing webhooks without a database: the signature (vectors computed here), the SSRF guard, the
 * HTTP sender against a local server, the envelope and who receives what.
 */
import http from 'http';
import { AddressInfo } from 'net';
import { createHmac } from 'crypto';
import ConfigManager, { WebhooksConfig } from '@TenshiJS/config/ConfigManager';
import { signWebhook, verifyWebhookSignature, WEBHOOK_SIGNATURE_HEADER } from '@TenshiJS/webhooks/WebhookSignature';
import { assertDeliverableUrl, blocksPrivateNetworks, guardedLookup, isAllowedHost, isBlockedAddress, isRefusedLiteral, parseWebhookUrl, WebhookUrlError } from '@TenshiJS/webhooks/SsrfGuard';
import { sendWebhook } from '@TenshiJS/webhooks/WebhookSender';
import { buildEnvelope, endpointMayReceive, newEventId } from '@TenshiJS/webhooks/WebhookDispatcher';
import { WebhookEndpoint } from '@TenshiJS/entity/WebhookEndpoint';

const config = ConfigManager.getInstance().getConfig();
const settings = (overrides: Partial<WebhooksConfig> = {}): WebhooksConfig => ({ ...config.WEBHOOKS, ...overrides });
const SECRET = 'whsec_test_secret_for_vectors';

describe('Tenshi-Signature', () => {
    it('is t=<timestamp>,v1=<hex HMAC-SHA256 of "<t>.<body>">', () => {
        const body = '{"id":"evt_1","type":"payment.succeeded"}';
        const expected = createHmac('sha256', SECRET).update(`1767225600.${body}`).digest('hex');
        expect(signWebhook(SECRET, body, 1767225600)).toBe(`t=1767225600,v1=${expected}`);
        expect(WEBHOOK_SIGNATURE_HEADER).toBe('Tenshi-Signature');
    });

    it('verifies the body, the secret and the age of the timestamp', () => {
        const body = Buffer.from('{"a":1}');
        const now = 1767225600;
        const header = signWebhook(SECRET, body, now);
        expect(verifyWebhookSignature(body, header, SECRET, 300, now + 10)).toBe(true);
        expect(verifyWebhookSignature(body.toString(), header, SECRET, 300, now)).toBe(true);
        expect(verifyWebhookSignature('{"a":2}', header, SECRET, 300, now)).toBe(false);
        expect(verifyWebhookSignature(body, header, 'another secret', 300, now)).toBe(false);
        expect(verifyWebhookSignature(body, header, SECRET, 300, now + 301)).toBe(false);
        expect(verifyWebhookSignature(body, header, SECRET, 0, now + 99999)).toBe(true);
        expect(verifyWebhookSignature(body, undefined, SECRET)).toBe(false);
        expect(verifyWebhookSignature(body, header, '')).toBe(false);
        // Several v1 (a secret in rotation): any of them may match
        expect(verifyWebhookSignature(body, `t=${now},v1=${'0'.repeat(64)},v1=${header.split('v1=')[1]}`, SECRET, 300, now)).toBe(true);
    });
});

describe('SSRF guard', () => {
    it('refuses loopback, private, link-local, CGNAT, reserved and multicast addresses, also IPv4 inside IPv6', () => {
        for (const address of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1',
                               '0.0.0.0', '224.0.0.1', '255.255.255.255', '192.0.2.10', '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1',
                               'ff02::1', '::ffff:127.0.0.1', '::ffff:a00:1', '[::1]', 'not-an-ip', '2001:db8::1']) {
            expect([address, isBlockedAddress(address)]).toEqual([address, true]);
        }
        for (const address of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
            expect([address, isBlockedAddress(address)]).toEqual([address, false]);
        }
    });

    it('"auto" blocks only in production; the allowlist matches host names and addresses', () => {
        expect(blocksPrivateNetworks({ BLOCK_PRIVATE_NETWORKS: 'auto' }, { NODE_ENV: 'production' } as any)).toBe(true);
        expect(blocksPrivateNetworks({ BLOCK_PRIVATE_NETWORKS: 'auto' }, { NODE_ENV: 'test' } as any)).toBe(false);
        expect(blocksPrivateNetworks({ BLOCK_PRIVATE_NETWORKS: true }, {} as any)).toBe(true);
        expect(blocksPrivateNetworks({ BLOCK_PRIVATE_NETWORKS: false }, { NODE_ENV: 'production' } as any)).toBe(false);
        expect(isAllowedHost('Internal.Example.com', { ALLOWED_HOSTS: ['internal.example.com'] })).toBe(true);
        expect(isAllowedHost('[::1]', { ALLOWED_HOSTS: ['::1'] })).toBe(true);
        expect(isAllowedHost('other', { ALLOWED_HOSTS: [] })).toBe(false);
    });

    it('checks the form of the URL: scheme, credentials, https in production, length', () => {
        const base = settings();
        expect(parseWebhookUrl('https://hooks.example.com/x', base).hostname).toBe('hooks.example.com');
        expect(() => parseWebhookUrl('not a url', base)).toThrow(WebhookUrlError);
        expect(() => parseWebhookUrl('ftp://example.com/x', base)).toThrow(/http or https/);
        expect(() => parseWebhookUrl('https://user:pass@example.com/x', base)).toThrow(/user or a password/);
        expect(() => parseWebhookUrl(`https://example.com/${'a'.repeat(2001)}`, base)).toThrow(/2000/);
        expect(() => parseWebhookUrl('http://example.com/x', base, { NODE_ENV: 'production' } as any)).toThrow(/https/);
        // What is wrong, for the screen to say it in words
        const problemOf = (url: string, env?: any) => { try { parseWebhookUrl(url, base, env); return null; } catch (error) { return (error as WebhookUrlError).problem; } };
        expect(['not a url', 'ftp://example.com/x', 'https://user:pass@example.com/x', `https://example.com/${'a'.repeat(2001)}`].map(url => problemOf(url)))
            .toEqual(['invalid', 'scheme', 'credentials', 'too_long']);
        expect(problemOf('http://example.com/x', { NODE_ENV: 'production' })).toBe('https_only');
        expect(parseWebhookUrl('http://internal.local/x', settings({ ALLOWED_HOSTS: ['internal.local'] }), { NODE_ENV: 'production' } as any)).toBeTruthy();
    });

    it('resolves the host and refuses private answers (unless allowed); a host that does not resolve is refused', async () => {
        const blocking = settings({ BLOCK_PRIVATE_NETWORKS: true, ALLOWED_HOSTS: ['10.0.0.9'] });
        const lookup = async (host: string) => {
            if (host === 'public.example.com') return [{ address: '93.184.216.34', family: 4 }];
            if (host === 'mixed.example.com') return [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.1', family: 4 }];
            if (host === 'allowed-ip.example.com') return [{ address: '10.0.0.9', family: 4 }];
            if (host === 'empty.example.com') return [];
            throw new Error('ENOTFOUND');
        };
        await expect(assertDeliverableUrl('https://public.example.com/h', blocking, lookup)).resolves.toBeTruthy();
        await expect(assertDeliverableUrl('https://mixed.example.com/h', blocking, lookup)).rejects.toThrow(/private or local/);
        await expect(assertDeliverableUrl('https://allowed-ip.example.com/h', blocking, lookup)).resolves.toBeTruthy();
        await expect(assertDeliverableUrl('https://empty.example.com/h', blocking, lookup)).rejects.toThrow(/private or local/);
        await expect(assertDeliverableUrl('https://missing.example.com/h', blocking, lookup)).rejects.toThrow(/cannot be resolved/);
        await expect(assertDeliverableUrl('https://missing.example.com/h', blocking, lookup)).rejects.toHaveProperty('problem', 'not_found');
        await expect(assertDeliverableUrl('https://mixed.example.com/h', blocking, lookup)).rejects.toHaveProperty('problem', 'private');
        // Not blocking (development): nothing is resolved
        await expect(assertDeliverableUrl('http://10.0.0.1/h', settings({ BLOCK_PRIVATE_NETWORKS: false }), lookup)).resolves.toBeTruthy();
    });

    it('a host written as an address never reaches the lookup: it is refused before connecting', () => {
        const closed = settings({ BLOCK_PRIVATE_NETWORKS: true });
        for (const url of ['http://127.0.0.1/h', 'http://10.0.0.5:8080/h', 'http://169.254.169.254/latest', 'http://[::1]/h', 'http://[::ffff:10.0.0.1]/h', 'http://2130706433/h', 'http://0x7f.1/h']) {
            expect([url, isRefusedLiteral(parseWebhookUrl(url, closed).hostname, closed)]).toEqual([url, true]);
        }
        expect(isRefusedLiteral('8.8.8.8', closed)).toBe(false);
        // A name is for the lookup
        expect(isRefusedLiteral('localhost', closed)).toBe(false);
        expect(isRefusedLiteral('10.0.0.5', settings({ BLOCK_PRIVATE_NETWORKS: true, ALLOWED_HOSTS: ['10.0.0.5'] }))).toBe(false);
        expect(isRefusedLiteral('10.0.0.5', settings({ BLOCK_PRIVATE_NETWORKS: false }))).toBe(false);
    });

    it('the lookup of the connection checks again (no DNS rebinding) and answers the shape Node asks for', async () => {
        const lookup = guardedLookup(settings({ BLOCK_PRIVATE_NETWORKS: true }));
        const call = (host: string, options: any) => new Promise<any[]>((resolve) => (lookup as any)(host, options, (...args: any[]) => resolve(args)));
        const [blocked] = await call('127.0.0.1', {});
        expect(blocked).toBeInstanceOf(WebhookUrlError);
        const [error] = await call('nothing.invalid', {});
        expect(error).toBeTruthy();
        const open = guardedLookup(settings({ BLOCK_PRIVATE_NETWORKS: false }));
        const single = await new Promise<any[]>((resolve) => (open as any)('127.0.0.1', {}, (...args: any[]) => resolve(args)));
        expect(single).toEqual([null, '127.0.0.1', 4]);
        const all = await new Promise<any[]>((resolve) => (open as any)('127.0.0.1', { all: true }, (...args: any[]) => resolve(args)));
        expect(all[1]).toEqual([{ address: '127.0.0.1', family: 4 }]);
        const noOptions = await new Promise<any[]>((resolve) => (open as any)('127.0.0.1', (...args: any[]) => resolve(args)));
        expect(noOptions[1]).toBe('127.0.0.1');
        const allowed = guardedLookup(settings({ BLOCK_PRIVATE_NETWORKS: true, ALLOWED_HOSTS: ['127.0.0.1'] }));
        expect((await new Promise<any[]>((resolve) => (allowed as any)('127.0.0.1', {}, (...args: any[]) => resolve(args))))[1]).toBe('127.0.0.1');
    });
});

describe('the HTTP sender', () => {
    let server: http.Server;
    let base: string;
    const received: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];

    beforeAll(async () => {
        server = http.createServer((req, res) => {
            let body = '';
            req.on('data', chunk => { body += chunk; });
            req.on('end', () => {
                received.push({ headers: req.headers, body });
                if (req.url === '/ok') { res.writeHead(200); res.end('thanks'); }
                else if (req.url === '/big') { res.writeHead(200); res.end('x'.repeat(10000)); }
                else if (req.url === '/redirect') { res.writeHead(302, { Location: 'http://127.0.0.1/elsewhere' }); res.end(); }
                else if (req.url === '/slow') { setTimeout(() => { res.writeHead(200); res.end('late'); }, 500); }
                else { res.writeHead(500); res.end('broken'); }
            });
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    });

    const send = (path: string, extra: Partial<Parameters<typeof sendWebhook>[0]> = {}) =>
        sendWebhook({ url: `${base}${path}`, body: '{"a":1}', headers: { 'Content-Type': 'application/json', 'X-Test': 'yes' }, timeoutMs: 2000, maxResponseBytes: 100, ...extra });

    it('posts the body with the headers and keeps the start of the answer', async () => {
        const ok = await send('/ok');
        expect(ok).toEqual(expect.objectContaining({ ok: true, status: 200, body: 'thanks', error: null }));
        expect(ok.durationMs).toBeGreaterThanOrEqual(0);
        expect(received[received.length - 1]).toEqual(expect.objectContaining({ body: '{"a":1}' }));
        expect(received[received.length - 1].headers['x-test']).toBe('yes');
        const big = await send('/big');
        expect(big.body).toHaveLength(100);
    });

    it('a 5xx, a redirect, a timeout, a refused connection and an invalid URL are failures', async () => {
        expect(await send('/fail')).toEqual(expect.objectContaining({ ok: false, status: 500, error: 'answered 500' }));
        expect((await send('/redirect')).error).toMatch(/redirects are not followed/);
        expect((await send('/slow', { timeoutMs: 100 })).error).toMatch(/no answer in 100 ms/);
        expect((await sendWebhook({ url: 'http://127.0.0.1:1/x', body: '', headers: {}, timeoutMs: 500, maxResponseBytes: 10 })).status).toBeNull();
        expect((await sendWebhook({ url: '::not a url', body: '', headers: {}, timeoutMs: 500, maxResponseBytes: 10 })).error).toBe('invalid URL');
        // The SSRF guard of the connection
        const blocked = await send('/ok', { lookup: guardedLookup(settings({ BLOCK_PRIVATE_NETWORKS: true })), url: `http://localhost:${(server.address() as AddressInfo).port}/ok` });
        expect(blocked.error).toMatch(/SSRF protection/);
    });
});

describe('the envelope and who receives an event', () => {
    it('sends id, type, created_at and the data without the context', () => {
        const body = JSON.parse(buildEnvelope('evt_1', 'payment.succeeded', { paymentId: 1, userId: 'u', context: { ipAddress: '1.2.3.4' } }, new Date('2026-01-01T00:00:00Z')));
        expect(body).toEqual({ id: 'evt_1', type: 'payment.succeeded', created_at: '2026-01-01T00:00:00.000Z', data: { paymentId: 1, userId: 'u' } });
        expect(JSON.parse(buildEnvelope('evt_2', 'x', 'text')).data).toEqual({ value: 'text' });
        expect(newEventId()).toMatch(/^evt_[A-Za-z0-9_-]{24}$/);
    });

    it('the administrator gets every event; anybody else only its own', () => {
        const endpoint = Object.assign(new WebhookEndpoint(), { user_id: 'owner', organization_id: null });
        expect(endpointMayReceive(endpoint, config.SERVER.SUPER_ADMIN_ROLE, { userId: 'someone else', organizationId: 'org-b' })).toBe(true);
        expect(endpointMayReceive(endpoint, 'CUSTOMER', { userId: 'owner' })).toBe(true);
        expect(endpointMayReceive(endpoint, 'CUSTOMER', { userId: 'someone else' })).toBe(false);
        expect(endpointMayReceive(endpoint, null, undefined)).toBe(false);
    });

    it('phase 4: a destination of a company gets only the events of that company, whoever created it', () => {
        const ofA = Object.assign(new WebhookEndpoint(), { user_id: 'admin-of-a', organization_id: 'org-a' });
        expect(endpointMayReceive(ofA, 'CUSTOMER', { userId: 'someone', organizationId: 'org-a' })).toBe(true);
        expect(endpointMayReceive(ofA, 'CUSTOMER', { userId: 'admin-of-a', organizationId: 'org-b' })).toBe(false);
        // Created by the super admin inside a company: still only that company
        expect(endpointMayReceive(ofA, config.SERVER.SUPER_ADMIN_ROLE, { organizationId: 'org-b' })).toBe(false);
        // An event of no company never reaches a company
        expect(endpointMayReceive(ofA, 'CUSTOMER', { userId: 'admin-of-a' })).toBe(false);
        expect(endpointMayReceive(ofA, 'CUSTOMER', { userId: 'admin-of-a', organizationId: null })).toBe(false);
    });
});
