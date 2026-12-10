import { fitOf, overLimitMessage, PlanOverLimitError } from '@TenshiJS/billing/PlanFit';
import { planSeatCuts, planSeatReturns, planWorkspacePauses, planWorkspaceReturns } from '@TenshiJS/builtin/organization/services/PlanFitEnforcement';
import { memberPausedNotice, planFitPausedNotice, PLAN_FIT_NOTICES } from '@TenshiJS/builtin/notification/subscribers/PlanFitNotices';
import { actionOf } from '@TenshiJS/builtin/notification/utils/NotificationAction';
import { payloadOf } from '@TenshiJS/builtin/notification/utils/SystemNotice';
import { emailLink } from '@TenshiJS/services/EmailServices/EmailLinks';
import ConfigManager from '@TenshiJS/config/ConfigManager';

/*
    2.1p (ADR 0031): the plan fit (what a company has active against a plan) and the pure planners of what is paused when a plan shrinks
    without a choice (a cancel, an expiry) and of what comes back when it grows. No database: the rows are given.
*/

const day = (n: number) => new Date(Date.UTC(2026, 0, n));

describe('fitOf: what a company has active against the limits of a plan', () => {
    const members = (used: number, invitations = 0) => ({ metric: 'members', missing: null, used, members: used - invitations, invitations });
    const workspaces = (used: number) => ({ metric: 'client_workspaces', missing: 0, used });

    it('fits when every metric is within its limit (equal is fine)', () => {
        expect(fitOf('pro', { members: 10, client_workspaces: 3 }, [members(10, 2), workspaces(3)])).toEqual({ plan_code: 'pro', fits: true, over: [] });
    });

    it('names each metric over the limit, with the members and invitations that make up the seats', () => {
        const fit = fitOf('free', { members: 2 }, [members(4, 1), workspaces(1)]);
        expect(fit.fits).toBe(false);
        expect(fit.over).toEqual([
            { metric: 'members', limit: 2, used: 4, members: 3, invitations: 1 },
            // client_workspaces is opt-in: a plan without the limit allows none
            { metric: 'client_workspaces', limit: 0, used: 1 },
        ]);
    });

    it('a plan without a members limit has no cap, and a metric whose switch is off is never measured', () => {
        expect(fitOf('free', {}, [members(500)]).fits).toBe(true);
        expect(fitOf('free', { members: 1 }, []).fits).toBe(true);
    });

    it('the 409 says what is over and how to fix it, and carries the fit', () => {
        const fit = fitOf('free', { members: 2 }, [members(3, 1)]);
        expect(overLimitMessage(fit)).toMatch(/"free" allows 2 members .* has 3/);
        const error = new PlanOverLimitError(fit);
        expect(error.code).toBe('plan_over_limit');
        expect(error.fit.over[0].metric).toBe('members');
    });
});

describe('the planners of the plan fit', () => {
    it('seats: invitations go first (newest first), then members (last joined first), never an owner', () => {
        const invitations = [{ id: 1, created: day(1) }, { id: 2, created: day(5) }];
        const members = [{ id: 10, owner: true, joined: day(9) }, { id: 11, owner: false, joined: day(2) }, { id: 12, owner: false, joined: day(3) }];
        // 5 seats on a plan of 2: both invitations, then member 12 (the last joined that is not an owner)
        expect(planSeatCuts(2, invitations, members)).toEqual({ invitations: [2, 1], members: [12] });
        // 5 seats on a plan of 4: only the newest invitation
        expect(planSeatCuts(4, invitations, members)).toEqual({ invitations: [2], members: [] });
        // Within the limit: nothing
        expect(planSeatCuts(5, invitations, members)).toEqual({ invitations: [], members: [] });
        // Only owners left over the limit: they are never cut
        expect(planSeatCuts(0, [], [{ id: 10, owner: true, joined: day(1) }])).toEqual({ invitations: [], members: [] });
    });

    it('seats come back last paused first, as many as there is room for', () => {
        const suspended = [{ id: 1, suspendedAt: day(1), joined: day(1) }, { id: 2, suspendedAt: day(4), joined: day(2) }, { id: 3, suspendedAt: day(4), joined: day(1) }];
        expect(planSeatReturns(2, suspended)).toEqual([3, 2]);
        expect(planSeatReturns(0, suspended)).toEqual([]);
        expect(planSeatReturns(9, suspended)).toEqual([3, 2, 1]);
    });

    it('client workspaces: the newest are paused; the last paused come back first', () => {
        const active = [{ id: 'a', created: day(1) }, { id: 'b', created: day(2) }, { id: 'c', created: day(3) }];
        expect(planWorkspacePauses(1, active)).toEqual(['c', 'b']);
        expect(planWorkspacePauses(3, active)).toEqual([]);
        expect(planWorkspacePauses(-1, active)).toEqual(['c', 'b', 'a']);
        const paused = [{ id: 'b', created: day(2), pausedAt: day(10) }, { id: 'c', created: day(3), pausedAt: day(12) }];
        expect(planWorkspaceReturns(1, paused)).toEqual(['c']);
        expect(planWorkspaceReturns(0, paused)).toEqual([]);
    });
});

describe('the notices of the plan fit', () => {
    it('the people who pay read what was paused, in English and in Spanish, with the button to the plans', () => {
        const notice = planFitPausedNotice('Acme', 'Free', { invitations: 1, people: 2, workspaces: 0 }, 'org-1', 'https://app.example.com/billing/plans');
        expect(notice.code).toBe(PLAN_FIT_NOTICES.PAUSED);
        expect(notice.texts.en.message).toContain('the access of 2 people is on pause, 1 pending invitation canceled');
        expect(notice.texts.es.message).toContain('el acceso de 2 personas quedó en pausa, 1 invitación pendiente cancelada');
        expect(notice.texts.es.message).toContain('No se borró nada');
        expect(notice.button?.url).toBe('https://app.example.com/billing/plans');
        expect(planFitPausedNotice('Acme', 'Free', { invitations: 0, people: 0, workspaces: 2 }, 'org-1', '').button).toBeUndefined();
    });

    it('a suspended member reads that their access is on pause because of the plan of the company', () => {
        const notice = memberPausedNotice('Acme', 'org-1', 'https://app.example.com/account/companies');
        expect(notice.code).toBe(PLAN_FIT_NOTICES.MEMBER_PAUSED);
        expect(notice.texts.es.subject).toBe('Tu acceso a Acme está en pausa por el plan de la empresa');
        expect(notice.payload).toEqual({ organization_id: 'org-1', reason: 'plan_limit' });
        expect(notice.button).toEqual({ url: 'https://app.example.com/account/companies', label: expect.objectContaining({ en: 'See my companies', es: 'Ver mis empresas' }) });
        expect(memberPausedNotice('Acme', 'org-1', '').button).toBeUndefined();
    });

    it('the bell gets the button of the notice: the page as a path of the front end, and its text in the language of the person', () => {
        const config = ConfigManager.getInstance().getConfig();
        const front = config.COMPANY.FRONT_END_HOST;
        config.COMPANY.FRONT_END_HOST = 'https://app.example.com/';
        try {
            expect(emailLink('plans')).toBe('https://app.example.com/billing/plans');
            expect(emailLink('companies')).toBe('https://app.example.com/account/companies');
            expect(payloadOf(memberPausedNotice('Acme', 'org-1', emailLink('companies')), 'es')).toEqual(
                { organization_id: 'org-1', reason: 'plan_limit', action_url: '/account/companies', action_text: 'Ver mis empresas' });
            // A page that is not of the front end keeps its full address, and a notice without a button keeps its payload
            expect(payloadOf(memberPausedNotice('Acme', 'org-1', 'https://other.example.com/x'), 'en')?.action_url).toBe('https://other.example.com/x');
            expect(payloadOf(memberPausedNotice('Acme', 'org-1', ''), 'en')).toEqual({ organization_id: 'org-1', reason: 'plan_limit' });
        } finally {
            config.COMPANY.FRONT_END_HOST = front;
        }
    });
});

describe('the button of a notification (actionOf)', () => {
    it('is the one of the template, else the one of the payload', () => {
        expect(actionOf({ action_url: '/news', action_text: 'Read' }, { action_url: '/billing' })).toEqual({ action_url: '/news', action_text: 'Read' });
        expect(actionOf({ action_url: null, action_text: null }, { action_url: '/billing', action_text: 'Open billing' })).toEqual({ action_url: '/billing', action_text: 'Open billing' });
        expect(actionOf(null, JSON.stringify({ action_url: 'https://app.example.com/x' }))).toEqual({ action_url: 'https://app.example.com/x', action_text: null });
        expect(actionOf(null, null)).toEqual({ action_url: null, action_text: null });
    });

    it('never takes another scheme nor another host written as a path from a payload', () => {
        for (const url of ['javascript:alert(1)', '//evil.example.com', '/\\evil.example.com', 'data:text/html,x', 7, '']) {
            expect(actionOf(null, { action_url: url, action_text: 'x' })).toEqual({ action_url: null, action_text: null });
        }
        expect(actionOf(null, 'not json')).toEqual({ action_url: null, action_text: null });
        expect(actionOf(null, ['/billing'])).toEqual({ action_url: null, action_text: null });
    });
});
