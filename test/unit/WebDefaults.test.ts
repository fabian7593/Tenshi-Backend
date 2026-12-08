import fs from 'fs';
import path from 'path';
import { CORE_DEFAULTS } from '../../tenshi/config/ConfigManager';

/*
    2.1m, point 7: the values of tenshi-config.json (which is committed) that point to the web match the web of development: it
    runs on port 3001 and the backend on 3000. The fake checkout (PAYMENTS.PROVIDERS.FAKE.CHECKOUT_URL) stays empty: it is the backend.
*/

const file = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../tenshi-config.json'), 'utf8'));

describe('the defaults that point to the web', () => {
    it('payments return to the routes of the web (3001): billing/return and the plans page with ?canceled=1', () => {
        expect(file.PAYMENTS.RETURN_URL).toBe('http://localhost:3001/billing/return');
        expect(file.PAYMENTS.CANCEL_URL).toBe('http://localhost:3001/billing/plans?canceled=1');
        expect(file.PAYMENTS.PROVIDERS.FAKE.CHECKOUT_URL).toBe('');
    });

    it('the front end of the emails, the login link and the return of OAuth are the web; the backend stays on 3000', () => {
        expect(file.COMPANY.FRONT_END_HOST).toBe('http://localhost:3001/');
        expect(file.COMPANY.LOGIN_URL).toBe('http://localhost:3001/');
        expect(file.OAUTH.FRONTEND_REDIRECT_URL).toBe('http://localhost:3001/oauth/callback');
        expect(file.COMPANY.BACKEND_HOST).toBe('http://localhost:3000/');
        expect(file.SERVER.PORT).toBe(3000);
        expect(CORE_DEFAULTS.COMPANY.FRONT_END_HOST).toBe('http://localhost:3001/');
        expect(CORE_DEFAULTS.COMPANY.LOGIN_URL).toBe('http://localhost:3001/');
    });

    it('CORS allows the web, and no address of the file points to the old port 4200', () => {
        expect(file.SERVER.CORS.ALLOWED_ORIGINS).toContain('http://localhost:3001');
        expect(JSON.stringify(file)).not.toContain('4200');
    });
});
