import ConfigManager from '@TenshiJS/config/ConfigManager';
import { SUPPORTED_LANGUAGES } from '@TenshiJS/i18n/Languages';
import { desiredRoles } from '@TenshiJS/rbac/RbacSeeder';
import { factoryRoleText, roleNameIn, roleTextChange, roleTextIn } from '@TenshiJS/rbac/RoleTexts';

/*
    The texts of the roles (2.1r.2): the ones Tenshi ships read in the language of each person while nobody changes them; a role somebody
    renamed or made comes as they wrote it. With the database: test/e2e/RoleTexts.e2e.test.ts.
*/

const config = ConfigManager.getInstance().getConfig();
const client = { name: 'Client', description: 'The role of the accounts that register.', textsKey: 'client' as const };
const renamed = { name: 'Staff', description: 'Our people', textsKey: null };

describe('the texts of a role', () => {
    it('a role of Tenshi reads in each language, and one somebody wrote reads the same in all of them', () => {
        expect(roleTextIn(client, 'pt-BR')).toEqual({ name: 'Cliente', description: 'A função das contas que se cadastram.' });
        expect(roleTextIn(client, 'en')).toEqual({ name: client.name, description: client.description });
        for (const language of SUPPORTED_LANGUAGES) expect(roleTextIn(renamed, language)).toEqual({ name: 'Staff', description: 'Our people' });
        expect(roleNameIn({ name: 'Old cache', description: null }, 'ja')).toBe('Old cache');
        expect(roleNameIn(null, 'ja')).toBeNull();
    });

    it('the admin manages the application, or a company in multi-tenant', () => {
        expect(factoryRoleText('admin', 'es', 'single').description).toMatch(/aplicación/);
        expect(factoryRoleText('admin', 'es', 'multi').description).toMatch(/empresa/);
    });

    it('the admin of a company is not promised the roles: organization.role_manage is the owner\'s until the owner gives it', () => {
        expect(factoryRoleText('admin', 'en', 'multi').description).toMatch(/^Manages a company: its members, invitations, billing and settings\. The owner may also/);
        expect(factoryRoleText('admin', 'es', 'multi').description).toMatch(/^Administra una empresa: sus miembros, invitaciones, facturación y configuración\. El dueño/);
    });

    it('the role of the accounts that register is a member of a company, or a client where there are no companies', () => {
        const names = (mode: 'single' | 'multi') => SUPPORTED_LANGUAGES.map(language => factoryRoleText('client', language, mode).name);
        expect(names('single')).toEqual(['Client', 'Cliente', 'Cliente', '客户', 'クライアント']);
        expect(names('multi')).toEqual(['Member', 'Miembro', 'Membro', '成员', 'メンバー']);
        for (const language of SUPPORTED_LANGUAGES) {
            const { description } = factoryRoleText('client', language, 'multi');
            expect(description).not.toBe(factoryRoleText('client', language, 'single').description);
            expect(description).not.toMatch(/organization\./);
        }
    });

    it('the seed writes the English texts of the same files', () => {
        const multi = desiredRoles({ ...config, TENANCY: { ...config.TENANCY, MODE: 'multi' } });
        expect(multi.map(role => [role.systemKey, role.name, role.description])).toEqual((['super_admin', 'admin', 'client', 'owner'] as const)
            .map(key => [key, factoryRoleText(key, 'en', 'multi').name, factoryRoleText(key, 'en', 'multi').description]));
    });
});

describe('what an edit changes', () => {
    it('a text of Tenshi sent back in any language is not a change', () => {
        const none = { changes: {}, columns: {} };
        expect(roleTextChange(client, { name: 'Cliente', description: client.description }, 'es')).toEqual(none);
        expect(roleTextChange(client, { name: 'クライアント' }, 'es')).toEqual(none);
        expect(roleTextChange(client, {}, 'es')).toEqual(none);
        expect(roleTextChange(renamed, { name: 'Staff', description: 'Our people' }, 'es')).toEqual(none);
    });

    it('writing one text makes the role theirs: the other one stays as the person read it', () => {
        expect(roleTextChange(client, { name: 'Alumno' }, 'es')).toEqual({
            changes: { name: { from: 'Client', to: 'Alumno' } },
            columns: { name: 'Alumno', description: 'El rol de las cuentas que se registran.', texts_key: null },
        });
        expect(roleTextChange(client, { description: null }, 'es').columns).toEqual({ name: 'Cliente', description: null, texts_key: null });
    });

    it('a role somebody wrote saves only what changes', () => {
        expect(roleTextChange(renamed, { name: 'Client', description: 'Our people' }, 'es'))
            .toEqual({ changes: { name: { from: 'Staff', to: 'Client' } }, columns: { name: 'Client' } });
    });
});
