import express, { Router } from 'express';
import { entryMatchesPattern, findRoute, isPublicPath, normalizeRoutePath, routesOf } from '@TenshiJS/middlewares/PublicRoutes';

function buildApp() {
    const app = express();
    const auth = Router();
    auth.post('/auth/login', (_req, res) => { res.end(); });
    auth.post('/auth/register', (_req, res) => { res.end(); });
    auth.get('/auth/login_history', (_req, res) => { res.end(); });
    auth.get('/refresh_token/:refreshToken', (_req, res) => { res.end(); });
    auth.delete('/refresh_token/:refreshToken', (_req, res) => { res.end(); });
    auth.get('/email/campaigns/:id', (_req, res) => { res.end(); });
    auth.get('/public/docs/:page', (_req, res) => { res.end(); });
    const users = Router();
    users.get('/login_history/get_all', (_req, res) => { res.end(); });
    app.use(auth);
    app.use(users);
    return app;
}

describe('PublicRoutes', () => {
    const app = buildApp();
    const routes = routesOf(app);
    const entries = ['/auth/login', '/auth/register', '/refresh_token', '/public/*'];

    it('reads the routes of the routers mounted on "/" and caches them', () => {
        expect(routes).not.toBeNull();
        expect(routes!.map(r => r.pattern)).toEqual(expect.arrayContaining(['/auth/login', '/refresh_token/:refreshToken', '/login_history/get_all']));
        expect(routesOf(app)).toBe(routes);
        expect(routesOf({})).toBeNull();
    });

    it('opens the exact routes of the list', () => {
        expect(isPublicPath(entries, '/auth/login', 'POST', routes)).toBe(true);
        expect(isPublicPath(entries, '/auth/register', 'POST', routes)).toBe(true);
    });

    it('never opens a route because it contains an entry as text (the old includes() rule)', () => {
        expect(isPublicPath(['/login'], '/auth/login', 'POST', routes)).toBe(false);
        expect(isPublicPath(['/login'], '/login_history/get_all', 'GET', routes)).toBe(false);
        expect(isPublicPath(entries, '/auth/login_history', 'GET', routes)).toBe(false);
        // A URL parameter whose value is a public entry does not open a private route
        expect(isPublicPath(['/login'], '/email/campaigns/login', 'GET', routes)).toBe(false);
    });

    it('opens a route with parameters by its route or by its route without the parameters', () => {
        expect(isPublicPath(['/refresh_token'], '/refresh_token/abc.def.ghi', 'GET', routes)).toBe(true);
        expect(isPublicPath(['/refresh_token/:refreshToken'], '/refresh_token/abc', 'GET', routes)).toBe(true);
        expect(isPublicPath(['/refresh_token/:anyName'], '/refresh_token/abc', 'GET', routes)).toBe(true);
    });

    it('takes the method into account: the same path with another method can stay private', () => {
        const other = express();
        const router = Router();
        router.post('/auth/login', (_req, res) => { res.end(); });
        router.get('/auth/:action', (_req, res) => { res.end(); });
        other.use(router);
        const otherRoutes = routesOf(other);

        expect(isPublicPath(['/auth/login'], '/auth/login', 'POST', otherRoutes)).toBe(true);
        // GET /auth/login lands on the private GET /auth/:action
        expect(isPublicPath(['/auth/login'], '/auth/login', 'GET', otherRoutes)).toBe(false);
        expect(findRoute(otherRoutes!, '/auth/login', 'POST')?.pattern).toBe('/auth/login');
        expect(findRoute(otherRoutes!, '/auth/login', 'HEAD')?.pattern).toBe('/auth/:action');
        expect(findRoute(routes!, '/auth/login', 'PUT')).toBeNull();
    });

    it('ignores letter case and a trailing slash, like the Express router', () => {
        expect(isPublicPath(entries, '/AUTH/Login/', 'POST', routes)).toBe(true);
        expect(normalizeRoutePath('//Auth//Login/')).toBe('/auth/login');
        expect(normalizeRoutePath('/')).toBe('/');
    });

    it('opens everything below an entry ending in "/*"', () => {
        expect(isPublicPath(entries, '/public/docs/intro', 'GET', routes)).toBe(true);
        expect(entryMatchesPattern('/public/*', '/publicity/:x')).toBe(false);
        expect(entryMatchesPattern('/*', '/anything/:x')).toBe(true);
    });

    it('a path that lands on no route is public only when it is exactly an entry', () => {
        expect(isPublicPath(entries, '/auth/register', 'GET', routes)).toBe(true);
        expect(isPublicPath(entries, '/refresh_token_extra', 'GET', routes)).toBe(false);
        expect(isPublicPath(entries, '/unknown/login', 'GET', routes)).toBe(false);
    });

    it('without the routes only exact and "/*" entries match', () => {
        expect(isPublicPath(entries, '/auth/login', 'POST', null)).toBe(true);
        expect(isPublicPath(entries, '/refresh_token/abc', 'GET', null)).toBe(false);
        expect(isPublicPath(entries, '/public/docs/x', 'GET', null)).toBe(true);
        expect(isPublicPath([], '/auth/login', 'POST', routes)).toBe(false);
    });
});
