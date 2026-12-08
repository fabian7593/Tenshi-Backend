import express from 'express';
import request from 'supertest';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import RateLimitMiddleware, { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { getIpAddress } from '@TenshiJS/utils/httpUtils';
import { getStatus } from '@TenshiJS/utils/jsonUtils';
import { ConstStatusJson } from '@TenshiJS/consts/Const';

const config = ConfigManager.getInstance().getConfig();

// As with SERVER.TRUST_PROXY = "loopback": supertest connects through loopback,
// so each request can bring its client IP in x-forwarded-for
function buildApp(trustProxy: string | null = 'loopback') {
    const app = express();
    if (trustProxy !== null) {
        app.set('trust proxy', trustProxy);
    }
    app.use(RateLimitMiddleware);
    app.get('/ip', (req, res) => { res.json({ ip: getIpAddress(req) }); });
    return app;
}

const hit = (app: express.Express, ip?: string) => {
    const r = request(app).get('/ip');
    return ip ? r.set('x-forwarded-for', ip) : r;
};

describe('RateLimitMiddleware', () => {
    const original = config.SERVER.RATE_LIMIT;

    beforeEach(() => {
        resetRateLimitForTests();
        config.SERVER.RATE_LIMIT = { ENABLED: true, MAX_REQUESTS: 3, WINDOW_SECONDS: 60, SKIP_PRIVATE_IPS: false };
    });

    afterAll(() => {
        config.SERVER.RATE_LIMIT = original;
        resetRateLimitForTests();
    });

    it('the 429 status exists (before, getStatus returned undefined and the limiter crashed)', () => {
        expect(getStatus(ConstStatusJson.TOO_MANY_REQUESTS)).toEqual({ name: 'Too Many Requests', id: 12, httpStatus: 429 });
    });

    it('one limiter shared by every request: after the limit it answers 429 with Retry-After', async () => {
        const app = buildApp();
        for (let i = 0; i < 3; i++) {
            expect((await hit(app, '203.0.113.10')).status).toBe(200);
        }

        const blocked = await hit(app, '203.0.113.10');
        expect(blocked.status).toBe(429);
        expect(blocked.body).toEqual({
            status: { id: 12, message: 'Too Many Requests', http_code: 429 },
            data: { reason: 'rate_limited' },
            info: 'Too many requests, please try again later',
        });
        expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    });

    it('counts each client separately', async () => {
        const app = buildApp();
        for (let i = 0; i < 3; i++) await hit(app, '203.0.113.20');
        expect((await hit(app, '203.0.113.20')).status).toBe(429);
        expect((await hit(app, '198.51.100.7')).status).toBe(200);
    });

    it('limits loopback clients too unless SKIP_PRIVATE_IPS is set', async () => {
        const app = buildApp(null);
        for (let i = 0; i < 3; i++) expect((await hit(app)).status).toBe(200);
        expect((await hit(app)).status).toBe(429);

        resetRateLimitForTests();
        config.SERVER.RATE_LIMIT = { ENABLED: true, MAX_REQUESTS: 1, WINDOW_SECONDS: 60, SKIP_PRIVATE_IPS: true };
        for (let i = 0; i < 4; i++) expect((await hit(app)).status).toBe(200);
    });

    it('without trust proxy a spoofed x-forwarded-for does not change the client', async () => {
        const app = buildApp(null);
        for (let i = 0; i < 3; i++) await hit(app, `203.0.113.${100 + i}`);
        expect((await hit(app, '203.0.113.200')).status).toBe(429);
    });

    it('does not limit when it is disabled', async () => {
        config.SERVER.RATE_LIMIT = { ENABLED: false, MAX_REQUESTS: 1, WINDOW_SECONDS: 60 };
        const app = buildApp();
        for (let i = 0; i < 5; i++) expect((await hit(app, '203.0.113.30')).status).toBe(200);
    });

    it('creates a new limiter when the settings change', async () => {
        const app = buildApp();
        for (let i = 0; i < 3; i++) await hit(app, '203.0.113.40');
        expect((await hit(app, '203.0.113.40')).status).toBe(429);
        config.SERVER.RATE_LIMIT = { ENABLED: true, MAX_REQUESTS: 10, WINDOW_SECONDS: 60 };
        expect((await hit(app, '203.0.113.40')).status).toBe(200);
    });
});
