import ConfigManager from '@TenshiJS/config/ConfigManager';
import { hiddenAgencyPeopleSql, isWithinRole, resolveClientRole, ClientRoleInput, RoleShape } from '@TenshiJS/tenancy/AgencyAccess';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';

/*
    The resolution of the role of a person of an agency inside a client workspace (2.1l.2), without a database: the rule decides, the scope
    must reach the workspace, and after a transfer the client has the last word (it can only narrow what the rule gives).
*/

const PERMS: Record<string, string[]> = { member: ['read'], editor: ['read', 'write'], admin: ['read', 'write', 'manage'], billing: ['read', 'pay'] };
const base = (over: Partial<ClientRoleInput> = {}): ClientRoleInput => ({
    rule: { agencyRoleCode: 'staff', clientRoleCode: 'admin', scope: 'all' }, assigned: false, transferred: false, collaboratorRole: null,
    withinCollaborator: (rule, collaborator) => (PERMS[rule] ?? []).every(key => (PERMS[collaborator] ?? []).includes(key)), ...over,
});

describe('resolveClientRole', () => {
    it('no rule means no access, whatever else is true', () => {
        expect(resolveClientRole(base({ rule: null, assigned: true }))).toBeNull();
    });

    it('a rule for every workspace gives its role without an assignment', () => {
        expect(resolveClientRole(base())).toBe('admin');
    });

    it('a rule for the assigned ones needs the assignment of that workspace', () => {
        const assignedRule = { agencyRoleCode: 'staff', clientRoleCode: 'editor', scope: 'assigned' as const };
        expect(resolveClientRole(base({ rule: assignedRule, assigned: false }))).toBeNull();
        expect(resolveClientRole(base({ rule: assignedRule, assigned: true }))).toBe('editor');
    });

    it('after a transfer the agency has no access until the client leaves it a collaborator role', () => {
        expect(resolveClientRole(base({ transferred: true }))).toBeNull();
    });

    it('after a transfer the client can only narrow: the role of the rule only when its permissions are within the collaborator role', () => {
        expect(resolveClientRole(base({ transferred: true, collaboratorRole: 'member' }))).toBe('member');
        expect(resolveClientRole(base({ transferred: true, collaboratorRole: 'admin' }))).toBe('admin');
        const editorRule = { agencyRoleCode: 'staff', clientRoleCode: 'editor', scope: 'all' as const };
        expect(resolveClientRole(base({ rule: editorRule, transferred: true, collaboratorRole: 'admin' }))).toBe('editor');
    });

    it('after a transfer a rule role of a lower or equal level with a permission the collaborator role lacks gives only the collaborator role', () => {
        const billingRule = { agencyRoleCode: 'staff', clientRoleCode: 'billing', scope: 'all' as const };
        expect(resolveClientRole(base({ rule: billingRule, transferred: true, collaboratorRole: 'member' }))).toBe('member');
        expect(resolveClientRole(base({ rule: billingRule, transferred: true, collaboratorRole: 'billing' }))).toBe('billing');
    });

    it('after a transfer an assigned scope still needs the assignment, and a missing rule still gives nothing', () => {
        const assignedRule = { agencyRoleCode: 'staff', clientRoleCode: 'admin', scope: 'assigned' as const };
        expect(resolveClientRole(base({ rule: assignedRule, transferred: true, collaboratorRole: 'member', assigned: false }))).toBeNull();
        expect(resolveClientRole(base({ rule: assignedRule, transferred: true, collaboratorRole: 'member', assigned: true }))).toBe('member');
        expect(resolveClientRole(base({ rule: null, transferred: true, collaboratorRole: 'member' }))).toBeNull();
    });
});

describe('isWithinRole', () => {
    const role = (level: number, permissions: Array<[string, string]>): RoleShape => ({ level, permissions: new Map(permissions) });
    const collaborator = role(40, [['read', 'all'], ['write', 'all'], ['pay', 'own']]);

    it('a role with a higher level is never within, even when its permissions are a subset', () => {
        expect(isWithinRole(role(60, [['read', 'all']]), collaborator)).toBe(false);
        expect(isWithinRole(role(41, []), collaborator)).toBe(false);
    });

    it('a role with the same or a lower level and a subset of the permissions is within', () => {
        expect(isWithinRole(role(40, [['read', 'all']]), collaborator)).toBe(true);
        expect(isWithinRole(role(20, [['read', 'all'], ['write', 'all']]), collaborator)).toBe(true);
        expect(isWithinRole(role(20, []), collaborator)).toBe(true);
    });

    it('a permission the collaborator lacks, or a wider scope than the collaborator has, is not within', () => {
        expect(isWithinRole(role(20, [['manage', 'all']]), collaborator)).toBe(false);
        expect(isWithinRole(role(20, [['pay', 'all']]), collaborator)).toBe(false);
        expect(isWithinRole(role(20, [['pay', 'own']]), collaborator)).toBe(true);
        expect(isWithinRole(role(20, [['read', 'own']]), collaborator)).toBe(true);
    });
});

describe('hiddenAgencyPeopleSql', () => {
    const tenancy = ConfigManager.getInstance().getConfig().TENANCY;
    const saved = { sub: tenancy.SUB_ACCOUNTS };
    afterEach(() => {
        tenancy.SUB_ACCOUNTS = saved.sub;
        setTenancyModeForTests(null);
    });

    it('with the shape off it hides nobody', () => {
        setTenancyModeForTests('multi');
        tenancy.SUB_ACCOUNTS = false;
        expect(hiddenAgencyPeopleSql('m')).toBe('1 = 1');
    });

    it('with the shape on it leaves out the people of the agency, and the alias is a few lower case letters only', () => {
        setTenancyModeForTests('multi');
        tenancy.SUB_ACCOUNTS = true;
        expect(hiddenAgencyPeopleSql('m')).toContain('NOT EXISTS');
        // Only while the agency owns the workspace: after the transfer every direct row is the client's
        expect(hiddenAgencyPeopleSql('m')).toContain('hc.transferred_at IS NULL');
        expect(() => hiddenAgencyPeopleSql('m; DROP TABLE users')).toThrow();
        expect(() => hiddenAgencyPeopleSql('M')).toThrow();
    });
});
