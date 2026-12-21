import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { runWithTenant } from '@TenshiJS/tenancy/TenantContext';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { PlanFeature } from '@TenshiJS/entity/PlanFeature';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { SubscriptionService } from '@TenshiJS/billing/SubscriptionService';
import { resetTusServerForTests } from '@TenshiJS/uploads/TusServer';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { createApp } from '@TenshiJS/app/App';
import { getFileStorage } from '@TenshiJS/services/FileStorage/FileStorageFactory';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';
import { responseProblems } from '../support/schemaCheck';

/*
    end to end, in multi-tenant mode: the branding of a company (2.1l.1). TENANCY.ORG_BRANDING (off, basic, white_label) and the plan
    features branding and white_label say what each company gets: name, accent color (WCAG contrast), logo from an upload, and with white label
    hiding the brand of the SaaS, a slug with a public read by it and the sender name of the invitations. A lower plan keeps what was
    saved and stops applying it. It only removes the rows and the files it created.
*/

const config = ConfigManager.getInstance().getConfig();
config.TENANCY.MODE = 'multi';
useDirectAdd();

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const OWNER = config.TENANCY.OWNER_ROLE;
const CLIENT = config.ROLES.CLIENT_ROLE;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PLAN_WL = `wl-${run}`;
const PLAN_BASIC = `basic-${run}`;
const PLAN_NONE = `none-${run}`;
const STORAGE_DIR = `.tmp-test/branding-${run}`;
const TUS = { 'Tus-Resumable': '1.0.0' };
const PART = 'application/offset+octet-stream';
const metadataOf = (values: Record<string, string>) => Object.entries(values).map(([key, value]) => `${key} ${Buffer.from(value).toString('base64')}`).join(',');

/** The first bytes of a PNG with the size [width] x [height] (all the logo rules read). */
function png(width: number, height: number, total: number = 200): Buffer {
    const bytes = Buffer.alloc(Math.max(total, 33), 1);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
    bytes.writeUInt32BE(13, 8);
    bytes.write('IHDR', 12, 'latin1');
    bytes.writeUInt32BE(width, 16);
    bytes.writeUInt32BE(height, 20);
    return bytes;
}

describeWithDb('e2e: branding of the company (basic and white label)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const planIds: number[] = [];
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const original = { path: config.FILE_STORAGE.LOCAL.PATH, provider: config.FILE_STORAGE.PROVIDER, branding: config.TENANCY.ORG_BRANDING };
    const fits = (body: unknown, route: string, method: string) => expect(responseProblems(body, route, method)).toEqual([]);
    const mode = (value: 'off' | 'basic' | 'white_label') => { config.TENANCY.ORG_BRANDING = value; resetCapabilitiesCacheForTests(); };
    const slugOf = async (organizationId: string): Promise<string> => (await (await Database.getInstance()).query('SELECT slug FROM organizations WHERE id = ?', [organizationId]))[0].slug;
    const publicBySlug = (slug: string) => api().get(`/organization/branding/public?slug=${encodeURIComponent(slug)}`).set('x-api-key', apiKey);
    const putBranding = (who: string, body: object) => api().put('/organization/branding').set(as(who)).send(body);
    const givePlan = async (organization: string, planCode: string) => {
        await runWithTenant(orgs[organization], () => new SubscriptionService().assign(ids[`owner${organization}`], planCode, null));
    };

    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    async function uploadWhole(who: string, content: Buffer, filename: string): Promise<string> {
        const created = await api().post('/uploads/files').set(as(who)).set(TUS).set('Upload-Length', String(content.length)).set('Upload-Metadata', metadataOf({ filename }));
        expect(created.status).toBe(201);
        const uploadId = String(created.headers.location).split('/').pop()!;
        expect((await api().patch(`/uploads/files/${uploadId}`).set(as(who)).set(TUS).set('Content-Type', PART).set('Upload-Offset', '0').send(content)).status).toBe(204);
        return uploadId;
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.FILE_STORAGE.PROVIDER = 'local';
        config.FILE_STORAGE.LOCAL.PATH = STORAGE_DIR;
        app = await createApp({ entities: [], routes: [] });
        const ds = await Database.getInstance();
        for (const who of ['ownerA', 'ownerB', 'memberA', 'invitee']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: CLIENT, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;

        for (const [code, features] of [[PLAN_WL, ['branding', 'white_label']], [PLAN_BASIC, ['branding']], [PLAN_NONE, []]] as Array<[string, string[]]>) {
            const plan = await ds.getRepository(Plan).save(Object.assign(new Plan(), { code, name: `Plan ${code}`, is_public: true, sort_order: 9 }));
            planIds.push(plan.id);
            await ds.getRepository(PlanPrice).save(Object.assign(new PlanPrice(), { plan_id: plan.id, type: 'recurring', amount: 1500, currency: 'USD', interval: 'month', interval_count: 1 }));
            for (const feature of features) await ds.getRepository(PlanFeature).save(Object.assign(new PlanFeature(), { plan_id: plan.id, feature }));
        }
        getPlanCatalog().invalidate();

        for (const org of ['A', 'B']) {
            const created = await api().post('/organization/add').set(as(`owner${org}`)).send({ name: `Café Ñandú ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
            await switchTo(`owner${org}`, orgs[org]);
        }
        expect((await api().post('/organization_member/add').set(as('ownerA')).send({ user_id: ids.memberA })).status).toBe(200);
        await switchTo('memberA', orgs.A);
        await givePlan('A', PLAN_WL);
        await givePlan('B', PLAN_BASIC);
    });

    afterAll(async () => {
        mode(original.branding);
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const organizations = Object.values(orgs);
        await ds.query('DELETE FROM documents WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM uploads WHERE user_id IN (?)', [userIds]);
        await deleteBillingRecordsOf(ds, userIds);
        await ds.getRepository(Subscription).delete({ user_id: Like(`${run}%`) });
        if (organizations.length > 0) {
            await ds.query('DELETE FROM subscriptions WHERE tenant_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_retired_slugs WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_invitations WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [organizations]);
        }
        if (planIds.length > 0) {
            await ds.query('DELETE FROM plan_features WHERE plan_id IN (?)', [planIds]);
            await ds.query('DELETE FROM plan_prices WHERE plan_id IN (?)', [planIds]);
            await ds.query('DELETE FROM plans WHERE id IN (?)', [planIds]);
        }
        getPlanCatalog().invalidate();
        const [ownerRole] = await ds.query('SELECT id FROM roles WHERE code = ? AND created_date >= ? AND organization_id IS NULL', [OWNER, startedAt]);
        if (ownerRole) {
            await ds.query('DELETE FROM role_permissions WHERE role_id = ?', [ownerRole.id]);
            await ds.query('DELETE FROM roles WHERE id = ?', [ownerRole.id]);
        }
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
        await ds.query('DELETE FROM auth_tickets WHERE created_date >= ?', [startedAt]);
        config.FILE_STORAGE.LOCAL.PATH = original.path;
        config.FILE_STORAGE.PROVIDER = original.provider;
        resetTusServerForTests();
        fs.rmSync(path.resolve(__dirname, '../..', STORAGE_DIR), { recursive: true, force: true });
        resetRateLimitForTests();
        getPermissionService().invalidate();
        await Database.closeConnection();
        setTenancyModeForTests(null);
        jest.restoreAllMocks();
    });

    it('with the switch off nothing exists: the routes answer 404 branding_off, the context has no branding and the capabilities say off', async () => {
        mode('off');
        for (const call of [api().get('/organization/branding').set(as('ownerA')), putBranding('ownerA', { display_name: 'X' }), api().delete('/organization/branding/logo').set(as('ownerA'))]) {
            const res = await call;
            expect(res.status).toBe(404);
            expect(res.body.data.reason).toBe('branding_off');
        }
        expect((await publicBySlug(await slugOf(orgs.A))).status).toBe(404);
        const context = await api().get('/me/context').set(as('ownerA'));
        expect(context.body.data.branding).toBeNull();
        expect((await api().get('/app/capabilities').set('x-api-key', apiKey)).body.data.saas.org_branding).toBe('off');
    });

    it('every company has a slug made from its name, and they are different', async () => {
        const [a, b] = [await slugOf(orgs.A), await slugOf(orgs.B)];
        expect(a).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
        expect(a.startsWith('cafe-nandu-a-')).toBe(true);
        expect(a).not.toBe(b);
    });

    it('basic: the owner reads and changes the name and the color; the answer follows the typed contract; the member sees it applied', async () => {
        mode('basic');
        expect((await api().get('/app/capabilities').set('x-api-key', apiKey)).body.data.saas.org_branding).toBe('basic');
        const read = await api().get('/organization/branding').set(as('ownerA'));
        expect(read.status).toBe(200);
        expect(read.body.data).toEqual(expect.objectContaining({ mode: 'basic', level: 'basic', applied: true, plan: PLAN_WL, plan_name: `Plan ${PLAN_WL}`, display_name: null, accent_color: null, logo: null, hide_powered_by: false }));
        fits(read.body, '/organization/branding', 'get');

        const changed = await putBranding('ownerA', { display_name: '  Café Ñandú  ', accent_color: '#0369A1' });
        expect(changed.status).toBe(200);
        expect(changed.body.data).toEqual(expect.objectContaining({ display_name: 'Café Ñandú', accent_color: '#0369a1', level: 'basic' }));
        expect(changed.body.data.on_accent).toEqual({ color: '#ffffff', ratio: expect.any(Number) });
        fits(changed.body, '/organization/branding', 'put');

        // A member of the company sees it applied in the context, and cannot change it
        const context = await api().get('/me/context').set(as('memberA'));
        expect(context.body.data.branding).toEqual({ display_name: 'Café Ñandú', logo_url: null, accent_color: '#0369a1', hide_powered_by: false });
        fits(context.body, '/me/context', 'get');
        expect((await putBranding('memberA', { display_name: 'Mine' })).status).toBe(403);
        expect((await api().get('/organization/branding').set(as('memberA'))).status).toBe(403);
        expect((await api().post('/organization/branding/logo').set(as('memberA')).send({ upload_id: 'a'.repeat(32) })).status).toBe(403);
        expect((await api().delete('/organization/branding/logo').set(as('memberA'))).status).toBe(403);

        // null clears; the company B has its own branding (it never reads the one of A)
        expect((await putBranding('ownerA', { display_name: null })).body.data.display_name).toBeNull();
        expect((await api().get('/organization/branding').set(as('ownerB'))).body.data).toEqual(expect.objectContaining({ display_name: null, accent_color: null, plan: PLAN_BASIC }));
        expect((await putBranding('ownerA', { display_name: 'Café Ñandú' })).status).toBe(200);
    });

    it('the color needs the contrast of WCAG AA on both themes: 400 low_contrast with the theme and the reason', async () => {
        const pale = await putBranding('ownerA', { accent_color: '#ffe066' });
        expect(pale.status).toBe(400);
        expect(pale.body.data.reason).toBe('low_contrast');
        expect(pale.body.data.field).toBe('accent_color');
        expect(pale.body.data.errors).toEqual([{ field: 'accent_color', code: 'invalid', params: { reason: 'low_contrast' } }]);
        expect(pale.body.data.details).toEqual(expect.arrayContaining([
            expect.objectContaining({ theme: 'light', ok: false, reason: 'too_light', required: 3 }),
            expect.objectContaining({ theme: 'dark', ok: true, reason: null }),
        ]));
        const dark = await putBranding('ownerA', { accent_color: '#0a0a14' });
        expect(dark.status).toBe(400);
        expect(dark.body.data.details).toEqual(expect.arrayContaining([expect.objectContaining({ theme: 'dark', ok: false, reason: 'too_dark' })]));
        // What was saved is untouched
        expect((await api().get('/organization/branding').set(as('ownerA'))).body.data.accent_color).toBe('#0369a1');
        // A wrong format is a field error
        const bad = await putBranding('ownerA', { accent_color: 'azul' });
        expect(bad.status).toBe(400);
        expect(bad.body.data.errors).toEqual([{ field: 'accent_color', code: 'format' }]);
        expect((await putBranding('ownerA', {})).status).toBe(400);
    });

    it('white label fields need the switch white_label (404 white_label_off) and the public read is not there with basic', async () => {
        const hidden = await putBranding('ownerA', { hide_powered_by: true });
        expect(hidden.status).toBe(404);
        expect(hidden.body.data.reason).toBe('white_label_off');
        expect((await putBranding('ownerA', { slug: 'cafe-a' })).status).toBe(404);
        expect((await publicBySlug(await slugOf(orgs.A))).status).toBe(404);
    });

    it('the logo: a finished upload of the person, read from its bytes, copied, public as an image, replaced and removed', async () => {
        const image = png(256, 128, 400);
        const uploadId = await uploadWhole('ownerA', image, 'logo.png');
        const set = await api().post('/organization/branding/logo').set(as('ownerA')).send({ upload_id: uploadId });
        expect(set.status).toBe(200);
        expect(set.body.data.logo).toEqual({ url: expect.stringMatching(/^\/organization\/branding\/logo_file\/[a-f0-9]{24}\.png$/), content_type: 'image/png', width: 256, height: 128 });
        fits(set.body, '/organization/branding/logo', 'post');

        // Anybody gets the image: no API key and no token
        const file = await api().get(set.body.data.logo.url);
        expect(file.status).toBe(200);
        expect(file.headers['content-type']).toBe('image/png');
        expect(file.headers['x-content-type-options']).toBe('nosniff');
        expect(Buffer.from(file.body).equals(image)).toBe(true);
        // The company id is nowhere in the address
        expect(set.body.data.logo.url).not.toContain(orgs.A);
        expect((await api().get('/organization/branding/logo_file/ffffffffffffffffffffffff.png')).status).toBe(404);
        expect((await api().get('/organization/branding/logo_file/..%2F..%2Fetc.png')).status).toBe(404);

        const context = await api().get('/me/context').set(as('memberA'));
        expect(context.body.data.branding.logo_url).toBe(set.body.data.logo.url);

        // A new logo replaces it: the old address stops working
        const second = await api().post('/organization/branding/logo').set(as('ownerA')).send({ upload_id: await uploadWhole('ownerA', png(100, 100), 'second.png') });
        expect(second.status).toBe(200);
        expect(second.body.data.logo.url).not.toBe(set.body.data.logo.url);
        expect((await api().get(set.body.data.logo.url)).status).toBe(404);
        expect((await api().get(second.body.data.logo.url)).status).toBe(200);
        // The old file is gone from the storage (nothing uses it any more)
        const storedKey = (url: string) => `organization-logos/${url.split('/').pop()}`;
        expect(await getFileStorage().exists(storedKey(set.body.data.logo.url))).toBe(false);
        expect(await getFileStorage().exists(storedKey(second.body.data.logo.url))).toBe(true);

        const removed = await api().delete('/organization/branding/logo').set(as('ownerA'));
        expect(removed.status).toBe(200);
        expect(removed.body.data.logo).toBeNull();
        fits(removed.body, '/organization/branding/logo', 'delete');
        expect((await api().get(second.body.data.logo.url)).status).toBe(404);
        expect(await getFileStorage().exists(storedKey(second.body.data.logo.url))).toBe(false);
        // Removing it again is harmless
        expect((await api().delete('/organization/branding/logo').set(as('ownerA'))).status).toBe(200);
    });

    it('the logo rules: type from the bytes, size, pixels, finished and own uploads', async () => {
        const send = (who: string, uploadId: string) => api().post('/organization/branding/logo').set(as(who)).send({ upload_id: uploadId });
        const reasonOf = (res: request.Response) => res.body.data.errors[0];

        // Not an image, whatever the name says
        const text = send('ownerA', await uploadWhole('ownerA', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'logo.png'));
        expect((await text).status).toBe(400);
        expect(reasonOf(await text)).toEqual({ field: 'upload_id', code: 'invalid', params: { reason: 'unsupported_type' } });
        // Pixels: too small, too big
        for (const [w, h] of [[32, 32], [64, 63], [2049, 100], [100, 4000]]) {
            const res = await send('ownerA', await uploadWhole('ownerA', png(w, h), 'logo.png'));
            expect(res.status).toBe(400);
            expect(reasonOf(res)).toEqual({ field: 'upload_id', code: 'out_of_range', params: { reason: 'dimensions', min: 64, max: 2048 } });
        }
        // The limits themselves are good
        expect((await send('ownerA', await uploadWhole('ownerA', png(64, 2048), 'logo.png'))).status).toBe(200);
        // Bytes
        const heavy = await send('ownerA', await uploadWhole('ownerA', png(128, 128, 512 * 1024 + 1), 'logo.png'));
        expect(heavy.status).toBe(400);
        expect(reasonOf(heavy)).toEqual({ field: 'upload_id', code: 'out_of_range', params: { reason: 'file_size', max: 512 * 1024 } });
        expect((await send('ownerA', await uploadWhole('ownerA', png(128, 128, 512 * 1024), 'logo.png'))).status).toBe(200);
        // Not finished
        const created = await api().post('/uploads/files').set(as('ownerA')).set(TUS).set('Upload-Length', '500').set('Upload-Metadata', metadataOf({ filename: 'half.png' }));
        const half = await send('ownerA', String(created.headers.location).split('/').pop()!);
        expect(half.status).toBe(400);
        expect(reasonOf(half)).toEqual({ field: 'upload_id', code: 'invalid', params: { reason: 'not_complete' } });
        // Not yours, not of this company, not an upload, bad body
        const someoneElses = await uploadWhole('memberA', png(128, 128), 'logo.png');
        expect(reasonOf(await send('ownerA', someoneElses))).toEqual({ field: 'upload_id', code: 'not_found' });
        const otherCompany = await uploadWhole('ownerB', png(128, 128), 'logo.png');
        expect(reasonOf(await send('ownerA', otherCompany))).toEqual({ field: 'upload_id', code: 'not_found' });
        expect(reasonOf(await send('ownerA', 'f'.repeat(32)))).toEqual({ field: 'upload_id', code: 'not_found' });
        expect(reasonOf(await api().post('/organization/branding/logo').set(as('ownerA')).send({}))).toEqual({ field: 'upload_id', code: 'required' });
        expect((await api().delete('/organization/branding/logo').set(as('ownerA'))).status).toBe(200);
    });

    it('white label: slug, hiding the SaaS brand and a public read with nothing private', async () => {
        mode('white_label');
        const slugA = await slugOf(orgs.A);
        const changed = await putBranding('ownerA', { slug: 'cafe-a', hide_powered_by: true, accent_color: '#0369a1' });
        expect(changed.status).toBe(200);
        expect(changed.body.data).toEqual(expect.objectContaining({ mode: 'white_label', level: 'white_label', slug: 'cafe-a', hide_powered_by: true }));
        expect((await api().get('/me/context').set(as('memberA'))).body.data.branding.hide_powered_by).toBe(true);

        const logo = await api().post('/organization/branding/logo').set(as('ownerA')).send({ upload_id: await uploadWhole('ownerA', png(128, 128), 'logo.png') });
        expect(logo.status).toBe(200);

        // Only the API key: the sign-in page of the company
        const open = await publicBySlug('cafe-a');
        expect(open.status).toBe(200);
        expect(open.body.data).toEqual({ display_name: 'Café Ñandú', logo_url: logo.body.data.logo.url, accent_color: '#0369a1', hide_powered_by: true });
        fits(open.body, '/organization/branding/public', 'get');
        expect(Object.keys(open.body.data).sort()).toEqual(['accent_color', 'display_name', 'hide_powered_by', 'logo_url']);
        expect(JSON.stringify(open.body)).not.toContain(orgs.A);
        expect(JSON.stringify(open.body)).not.toContain(ids.ownerA);
        // The API key is still needed, a JWT is not; the case of the slug does not matter
        expect([400, 401]).toContain((await api().get('/organization/branding/public?slug=cafe-a')).status);
        expect((await publicBySlug('CAFE-A')).status).toBe(200);
        // The old slug is not the company's any more
        expect((await publicBySlug(slugA)).status).toBe(404);
    });

    it('the same 404 for a slug that does not exist, a closed company, a reserved word, a bad slug and a company whose plan lacks white label', async () => {
        const missing = await publicBySlug('no-such-company');
        expect(missing.status).toBe(404);
        // B is on a plan with branding only
        const slugB = await slugOf(orgs.B);
        const lacking = await publicBySlug(slugB);
        // A closed company
        const ds = await Database.getInstance();
        await ds.query("UPDATE organizations SET status = 'closed' WHERE id = ?", [orgs.A]);
        const closed = await publicBySlug('cafe-a');
        await ds.query("UPDATE organizations SET status = 'active' WHERE id = ?", [orgs.A]);
        for (const res of [lacking, closed, await publicBySlug('admin'), await publicBySlug('a'), await api().get('/organization/branding/public').set('x-api-key', apiKey)]) {
            expect(res.status).toBe(404);
            expect(res.body).toEqual(missing.body);
        }
        expect(missing.body.data).toEqual({ reason: 'not_found' });
        // The logo of a closed company is gone too
        const logo = (await api().get('/organization/branding').set(as('ownerA'))).body.data.logo.url;
        await ds.query("UPDATE organizations SET status = 'closed' WHERE id = ?", [orgs.A]);
        expect((await api().get(logo)).status).toBe(404);
        await ds.query("UPDATE organizations SET status = 'active' WHERE id = ?", [orgs.A]);
        expect((await api().get(logo)).status).toBe(200);
    });

    it('the plan decides: basic only without white label (402), a plan with no branding applies nothing, and what was saved comes back with the plan', async () => {
        // B: branding yes, white label no
        const readB = await api().get('/organization/branding').set(as('ownerB'));
        expect(readB.body.data).toEqual(expect.objectContaining({ mode: 'white_label', level: 'basic', features: { branding: true, white_label: false, custom_domain: false } }));
        expect((await putBranding('ownerB', { display_name: 'Beta', accent_color: '#0369a1' })).status).toBe(200);
        const refused = await putBranding('ownerB', { hide_powered_by: true });
        expect(refused.status).toBe(402);
        expect(refused.body.data).toEqual(expect.objectContaining({ reason: 'feature_not_in_plan', feature: 'white_label', plan: PLAN_BASIC }));
        expect(typeof refused.body.data.upgrade_available).toBe('boolean');
        expect(refused.body.data.upgrade_available).toBe(true);
        expect((await putBranding('ownerB', { slug: 'beta-co' })).status).toBe(402);
        // B's context: branding applies, but not the hiding of the brand
        expect((await api().get('/me/context').set(as('ownerB'))).body.data.branding).toEqual({ display_name: 'Beta', logo_url: null, accent_color: '#0369a1', hide_powered_by: false });

        // A goes down to a plan with none of them: saved, not applied, never erased
        await givePlan('A', PLAN_NONE);
        const down = await api().get('/organization/branding').set(as('ownerA'));
        expect(down.status).toBe(200);
        expect(down.body.data).toEqual(expect.objectContaining({
            level: 'none', applied: false, features: { branding: false, white_label: false, custom_domain: false }, display_name: 'Café Ñandú', accent_color: '#0369a1', slug: 'cafe-a', hide_powered_by: true,
        }));
        expect(down.body.data.logo).not.toBeNull();
        expect((await api().get('/me/context').set(as('memberA'))).body.data.branding).toBeNull();
        expect((await publicBySlug('cafe-a')).status).toBe(404);
        expect((await api().get(down.body.data.logo.url)).status).toBe(404);
        const blocked = await putBranding('ownerA', { display_name: 'New' });
        expect(blocked.status).toBe(402);
        expect(blocked.body.data).toEqual(expect.objectContaining({ reason: 'feature_not_in_plan', feature: 'branding', plan: PLAN_NONE }));
        expect((await api().post('/organization/branding/logo').set(as('ownerA')).send({ upload_id: 'a'.repeat(32) })).status).toBe(402);
        expect((await api().delete('/organization/branding/logo').set(as('ownerA'))).status).toBe(402);

        // Back to a plan that has them: everything is as it was
        await givePlan('A', PLAN_WL);
        const up = await api().get('/organization/branding').set(as('ownerA'));
        expect(up.body.data).toEqual(expect.objectContaining({ level: 'white_label', display_name: 'Café Ñandú', slug: 'cafe-a', hide_powered_by: true }));
        expect((await publicBySlug('cafe-a')).status).toBe(200);
        expect((await api().get('/me/context').set(as('memberA'))).body.data.branding.display_name).toBe('Café Ñandú');
    });

    it('slugs: the format, reserved words, one company each, and a slug given up waits before another company takes it', async () => {
        for (const slug of ['ab', 'Acme', '-acme', 'ac--me']) expect((await putBranding('ownerA', { slug })).status).toBe(400);
        const reserved = await putBranding('ownerA', { slug: 'admin' });
        expect(reserved.status).toBe(400);
        expect(reserved.body.data.errors).toEqual([{ field: 'slug', code: 'invalid', params: { reason: 'reserved' } }]);
        // Same slug as itself is a no-op
        expect((await putBranding('ownerA', { slug: 'cafe-a' })).status).toBe(200);

        // B (white label by switch, but its plan lacks it) cannot; give it the plan to use a slug
        await givePlan('B', PLAN_WL);
        const taken = await putBranding('ownerB', { slug: 'cafe-a' });
        expect(taken.status).toBe(409);
        expect(taken.body.data.reason).toBe('slug_taken');
        expect(taken.body.data.errors).toEqual([{ field: 'slug', code: 'duplicate' }]);

        // A gives 'cafe-a' up: B has to wait, A may take it back at any time
        expect((await putBranding('ownerA', { slug: 'cafe-a2' })).status).toBe(200);
        const waiting = await putBranding('ownerB', { slug: 'cafe-a' });
        expect(waiting.status).toBe(409);
        expect(waiting.body.data.reason).toBe('slug_retired');
        expect(new Date(waiting.body.data.available_at).getTime()).toBeGreaterThan(Date.now() + 89 * 86_400_000);
        expect(waiting.body.data.errors).toEqual([{ field: 'slug', code: 'duplicate', params: { reason: 'retired' } }]);
        expect((await putBranding('ownerA', { slug: 'cafe-a' })).status).toBe(200);
        expect((await putBranding('ownerA', { slug: 'cafe-a2' })).status).toBe(200);

        // After the wait (the retirement is 91 days old) B takes it
        const ds = await Database.getInstance();
        await ds.query("UPDATE organization_retired_slugs SET retired_at = ? WHERE slug = 'cafe-a'", [new Date(Date.now() - 91 * 86_400_000)]);
        expect((await putBranding('ownerB', { slug: 'cafe-a' })).status).toBe(200);
        expect((await publicBySlug('cafe-a')).body.data.display_name).toBe('Beta');
        // The slug A had before is B's now: A cannot take it
        expect((await putBranding('ownerA', { slug: 'cafe-a' })).status).toBe(409);
    });

    it('the emails of the invitations: the name the company shows; white label also sends in that name (the address is the same)', async () => {
        const sent: any[] = [];
        (EmailService.prototype.sendEmail as jest.Mock).mockImplementation(async (options: any) => { sent.push(options); return true; });
        const invite = (who: string, email: string) => api().post('/organization_invitation/add').set(as(who)).send({ email, send_email: true });

        // White label, plan with it: the display name in the text and as the sender
        expect((await putBranding('ownerA', { display_name: 'Cafe Del Sur' })).status).toBe(200);
        expect((await invite('ownerA', emailOf('i1'))).status).toBe(200);
        expect(sent).toHaveLength(1);
        expect(sent[0].toMail).toBe(emailOf('i1'));
        expect(sent[0].subject).toContain('Cafe Del Sur');
        expect(sent[0].fromName).toBe('Cafe Del Sur');

        // Basic switch: the text says the shown name, the sender is the one of the SaaS
        mode('basic');
        expect((await invite('ownerA', emailOf('i2'))).status).toBe(200);
        expect(sent[1].subject).toContain('Cafe Del Sur');
        expect(sent[1].fromName).toBeUndefined();

        // A company without a display name and without branding is told by its name
        mode('off');
        expect((await invite('ownerA', emailOf('i3'))).status).toBe(200);
        expect(sent[2].subject).toContain(`Café Ñandú A ${run}`);
        expect(sent[2].fromName).toBeUndefined();

        // White label switch but a plan without it: no sender name
        mode('white_label');
        await givePlan('A', PLAN_BASIC);
        expect((await invite('ownerA', emailOf('i4'))).status).toBe(200);
        expect(sent[3].fromName).toBeUndefined();
        expect(sent[3].subject).toContain('Cafe Del Sur');
        await givePlan('A', PLAN_WL);
    });

    it('permissions: the platform does not change a company without entering it, and the token decides the company', async () => {
        // The super admin with no company: no company chosen
        const root = await api().put('/organization/branding').set(as('root')).send({ display_name: 'Root' });
        expect(root.status).toBe(403);
        expect((await api().get('/organization/branding').set(as('root'))).status).toBe(403);
        // No token, no key
        expect([400, 401]).toContain((await api().get('/organization/branding').set('x-api-key', apiKey)).status);
        // ?id= of another company is ignored: the one of the token is read
        const read = await api().get(`/organization/branding?id=${orgs.A}`).set(as('ownerB'));
        expect(read.body.data.name).toContain(` B ${run}`);
        // An id of another company in the body is ignored too: the change lands on the company of the token, never on the other one
        const before = (await api().get('/organization/branding').set(as('ownerA'))).body.data.display_name;
        const foreign = await api().put(`/organization/branding?id=${orgs.A}`).set(as('ownerB')).send({ id: orgs.A, organization_id: orgs.A, display_name: `Foreign ${run}` });
        expect(foreign.status).toBe(200);
        expect(foreign.body.data.name).toContain(` B ${run}`);
        expect((await api().get('/organization/branding').set(as('ownerA'))).body.data.display_name).toBe(before);
        await api().put('/organization/branding').set(as('ownerB')).send({ display_name: null });
    });
});
