import { COMPANY_ROLE_LEVELS, parseCompanyRoleChange, parseNewCompanyRole, roleCodeOf } from '@TenshiJS/builtin/organization/validations/OrganizationRoleValidations';

/*
    The bodies and the ?code= of the roles of a company: a mistake is an "invalid" rule with the stable codes of the fields.
*/

const fail = (run: () => unknown) => {
    try { run(); } catch (error: any) { return error; }
    throw new Error('it did not throw');
};
const req = (query: unknown) => ({ query }) as any;

describe('roleCodeOf', () => {
    it('is the trimmed code, and a missing or malformed code is a field error', () => {
        expect(roleCodeOf(req({ code: ' soporte ' }))).toBe('soporte');
        expect(fail(() => roleCodeOf(req({}))).fieldErrors).toEqual([{ field: 'code', code: 'required' }]);
        expect(fail(() => roleCodeOf(req({ code: '   ' }))).fieldErrors).toEqual([{ field: 'code', code: 'required' }]);
        expect(fail(() => roleCodeOf(req({ code: ['a', 'b'] }))).fieldErrors).toEqual([{ field: 'code', code: 'required' }]);
        expect(fail(() => roleCodeOf({} as any)).fieldErrors).toEqual([{ field: 'code', code: 'required' }]);
        expect(fail(() => roleCodeOf(req({ code: 'has space' }))).fieldErrors).toEqual([{ field: 'code', code: 'format' }]);
        expect(fail(() => roleCodeOf(req({ code: 'x'.repeat(101) }))).fieldErrors).toEqual([{ field: 'code', code: 'format' }]);
    });
});

describe('the bodies of a company role', () => {
    it('a new role needs code, name and a level between 11 and 59; permissions are optional', () => {
        expect(COMPANY_ROLE_LEVELS).toEqual({ min: 11, max: 59 });
        const made = parseNewCompanyRole({ code: 'soporte', name: 'Soporte', level: 30 });
        expect(made.input).toEqual(expect.objectContaining({ code: 'soporte', name: 'Soporte', level: 30 }));
        expect(made.grants).toEqual([]);
        expect(parseNewCompanyRole({ code: 'soporte', name: 'Soporte', level: 30, permissions: ['organization.member_read'] }).grants)
            .toEqual([{ key: 'organization.member_read', scope: 'all' }]);
        expect(fail(() => parseNewCompanyRole({ code: 'soporte', name: 'Soporte', level: 60 }))).toBeTruthy();
    });

    it('a change needs an object with at least one of name, description, level or permissions', () => {
        for (const body of [null, 'text', ['a'], 7]) expect(fail(() => parseCompanyRoleChange(body)).fieldErrors).toEqual([{ field: 'body', code: 'invalid' }]);
        expect(fail(() => parseCompanyRoleChange({})).fieldErrors).toEqual([{ field: 'body', code: 'required' }]);
        const onlyPermissions = parseCompanyRoleChange({ permissions: [] });
        expect(onlyPermissions.input).toEqual({ name: undefined, description: undefined, level: undefined });
        expect(onlyPermissions.grants).toEqual([]);
        const named = parseCompanyRoleChange({ name: 'New name', level: 40 });
        expect(named.input).toEqual(expect.objectContaining({ name: 'New name', level: 40 }));
        expect(named.grants).toBeNull();
    });
});
