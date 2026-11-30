import ConfigManager from '@TenshiJS/config/ConfigManager';
import { apiKeyClient, routeAllowed, sameSecret } from '@TenshiJS/utils/apiKeyUtils';
import { clientIpAddress, trustedClientIp } from '@TenshiJS/utils/trustedClientIp';
import Validations from '@TenshiJS/helpers/Validations';
import HttpAction from '@TenshiJS/helpers/HttpAction';
import { fakeRequest, fakeResponse } from '../support/http';

const config = ConfigManager.getInstance().getConfig();

describe('API keys', () => {
    const settings = {
        SECRET_API_KEY: 'main-key-0123456789',
        SCOPED_API_KEYS: [
            { NAME: 'partner', KEY: 'partner-key-0123456789', ROUTES: ['/auth/login', '/udc/*'] },
            { NAME: 'unsafe', KEY: 'main-key-0123456789', ROUTES: ['/*'] },
        ],
    };

    it('compares secrets in constant time and never accepts empty values', () => {
        expect(sameSecret('abc', 'abc')).toBe(true);
        expect(sameSecret('abc', 'abd')).toBe(false);
        expect(sameSecret('', '')).toBe(false);
        expect(sameSecret(['abc'], 'abc')).toBe(false);
        expect(sameSecret('abc', null)).toBe(false);
    });

    it('matches exact routes and "/*" prefixes only', () => {
        expect(routeAllowed('/auth/login', ['/auth/login'])).toBe(true);
        expect(routeAllowed('/auth/login2', ['/auth/login'])).toBe(false);
        expect(routeAllowed('/udc/get_all', ['/udc/*'])).toBe(true);
        expect(routeAllowed('/udcx', ['/udc/*'])).toBe(false);
        expect(routeAllowed('/x', null)).toBe(false);
    });

    it('opens every route with the main key and only its routes with a scoped key', () => {
        expect(apiKeyClient('main-key-0123456789', '/user/get_all', settings)).toBe('main');
        expect(apiKeyClient('partner-key-0123456789', '/udc/get_all', settings)).toBe('partner');
        expect(apiKeyClient('partner-key-0123456789', '/user/get_all', settings)).toBeNull();
        expect(apiKeyClient('nope', '/auth/login', settings)).toBeNull();
        expect(apiKeyClient(undefined, '/auth/login', settings)).toBeNull();
    });

    it('is what the x-api-key validation uses', () => {
        const original = { key: config.SERVER.SECRET_API_KEY, scoped: config.SERVER.SCOPED_API_KEYS };
        config.SERVER.SCOPED_API_KEYS = [{ NAME: 'partner', KEY: 'partner-key-0123456789', ROUTES: ['/udc/*'] }];
        try {
            const check = (path: string, key: string) => {
                const res = fakeResponse();
                const req = fakeRequest({ path, headers: { 'x-api-key': key } } as any);
                return { result: new Validations(req, new HttpAction(res)).validateRequireSecretApiKey(), status: res.statusCode };
            };
            expect(check('/udc/get_all', 'partner-key-0123456789').result).toBe(true);
            expect(check('/user/get_all', 'partner-key-0123456789')).toEqual({ result: null, status: 401 });
            expect(check('/user/get_all', config.SERVER.SECRET_API_KEY).result).toBe(true);
        } finally {
            config.SERVER.SECRET_API_KEY = original.key;
            config.SERVER.SCOPED_API_KEYS = original.scoped;
        }
    });
});

describe('trusted client IP', () => {
    const original = { ...config.SERVER.TRUSTED_CLIENT_IP! };
    afterEach(() => { config.SERVER.TRUSTED_CLIENT_IP = { ...original }; });

    const request = (headers: Record<string, string>) => fakeRequest({ headers, ip: '10.0.0.5' } as any);

    it('is ignored unless enabled and proven with the proxy key', () => {
        const req = request({ 'x-client-ip': '203.0.113.7', 'x-proxy-key': 'proxy-key-0123456789' });
        expect(trustedClientIp(req)).toBeNull();
        expect(clientIpAddress(req)).toBe('10.0.0.5');

        config.SERVER.TRUSTED_CLIENT_IP = { ENABLED: true, HEADER: 'x-client-ip', PROXY_KEY_HEADER: 'x-proxy-key', PROXY_KEY: 'proxy-key-0123456789' };
        expect(trustedClientIp(req)).toBe('203.0.113.7');
        expect(clientIpAddress(req)).toBe('203.0.113.7');
        expect(trustedClientIp(request({ 'x-client-ip': '203.0.113.7', 'x-proxy-key': 'wrong' }))).toBeNull();
        expect(trustedClientIp(request({ 'x-client-ip': '203.0.113.7' }))).toBeNull();
    });

    it('never believes private, loopback or malformed addresses', () => {
        config.SERVER.TRUSTED_CLIENT_IP = { ENABLED: true, HEADER: 'x-client-ip', PROXY_KEY_HEADER: 'x-proxy-key', PROXY_KEY: 'proxy-key-0123456789' };
        for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.10', '::1', 'not an ip', '1.2.3.4; DROP']) {
            expect(trustedClientIp(request({ 'x-client-ip': ip, 'x-proxy-key': 'proxy-key-0123456789' }))).toBeNull();
        }
        expect(trustedClientIp(request({ 'x-client-ip': '198.51.100.9, 10.0.0.1', 'x-proxy-key': 'proxy-key-0123456789' }))).toBe('198.51.100.9');
    });
});
