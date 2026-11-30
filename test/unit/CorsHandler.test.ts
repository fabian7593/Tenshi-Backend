import express from 'express';
import request from 'supertest';
import { createCorsHandler, CorsSettings, readCorsSettings, resetLoggedOriginsForTests } from '@TenshiJS/middlewares/CorsHandlerMiddleware';
import ConfigManager from '@TenshiJS/config/ConfigManager';

function buildApp(settings: CorsSettings, log: (m: string) => void = () => undefined) {
    const app = express();
    app.use(createCorsHandler(() => settings, log));
    app.get('/data', (_req, res) => { res.json({ ok: true }); });
    return app;
}

const enforce: CorsSettings = { mode: 'enforce', allowedOrigins: ['http://localhost:4200'], allowCredentials: true };

describe('CorsHandlerMiddleware', () => {
    beforeEach(() => resetLoggedOriginsForTests());

    it('answers the CORS headers to an allowed origin', async () => {
        const res = await request(buildApp(enforce)).get('/data').set('Origin', 'http://localhost:4200');
        expect(res.status).toBe(200);
        expect(res.headers['access-control-allow-origin']).toBe('http://localhost:4200');
        expect(res.headers['access-control-allow-credentials']).toBe('true');
        expect(res.headers['vary']).toContain('Origin');
    });

    it('does not copy back an origin that is not in the list (before: any origin, with credentials)', async () => {
        const log = jest.fn();
        const res = await request(buildApp(enforce, log)).get('/data').set('Origin', 'https://evil.example.net');
        expect(res.headers['access-control-allow-origin']).toBeUndefined();
        expect(res.headers['access-control-allow-credentials']).toBeUndefined();
        expect(log).toHaveBeenCalledTimes(1);
        // The same unknown origin is logged once
        await request(buildApp(enforce, log)).get('/data').set('Origin', 'https://evil.example.net');
        expect(log).toHaveBeenCalledTimes(1);
    });

    it('answers preflight requests without reaching the routes', async () => {
        const allowed = await request(buildApp(enforce)).options('/data').set('Origin', 'http://localhost:4200');
        expect(allowed.status).toBe(204);
        expect(allowed.headers['access-control-allow-methods']).toContain('DELETE');
        expect(allowed.headers['access-control-allow-headers']).toContain('X-Api-Key');

        const denied = await request(buildApp(enforce)).options('/data').set('Origin', 'https://evil.example.net');
        expect(denied.status).toBe(204);
        expect(denied.headers['access-control-allow-origin']).toBeUndefined();

        const noOrigin = await request(buildApp(enforce)).options('/data');
        expect(noOrigin.status).toBe(204);
    });

    it('lets requests without Origin (apps, servers) pass untouched', async () => {
        const res = await request(buildApp(enforce)).get('/data');
        expect(res.status).toBe(200);
        expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('never sends credentials with the "*" wildcard', async () => {
        const res = await request(buildApp({ mode: 'enforce', allowedOrigins: ['*'], allowCredentials: true }))
            .get('/data').set('Origin', 'https://any.example.org');
        expect(res.headers['access-control-allow-origin']).toBe('https://any.example.org');
        expect(res.headers['access-control-allow-credentials']).toBeUndefined();
    });

    it('observe mode answers every origin (migration aid) and logs the unknown ones', async () => {
        const log = jest.fn();
        const res = await request(buildApp({ ...enforce, mode: 'observe' }, log)).get('/data').set('Origin', 'https://other.example.org');
        expect(res.headers['access-control-allow-origin']).toBe('https://other.example.org');
        expect(log).toHaveBeenCalledWith(expect.stringContaining('https://other.example.org'));
    });

    it('reads SERVER.CORS from the configuration', () => {
        const config = ConfigManager.getInstance().getConfig();
        const original = config.SERVER.CORS;
        try {
            config.SERVER.CORS = { ALLOWED_ORIGINS: ['http://a.example.com/', '', 5 as any], ALLOW_CREDENTIALS: false };
            expect(readCorsSettings()).toEqual({ mode: 'enforce', allowedOrigins: ['http://a.example.com'], allowCredentials: false });
            config.SERVER.CORS = { MODE: 'observe', ALLOWED_ORIGINS: 'bad' as any };
            expect(readCorsSettings()).toEqual({ mode: 'observe', allowedOrigins: [], allowCredentials: true });
        } finally {
            config.SERVER.CORS = original;
        }
    });
});
