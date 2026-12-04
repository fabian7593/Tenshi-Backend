import { defineModule } from '@TenshiJS/modules/defineModule';
import { permissionTextsByKey } from '@TenshiJS/rbac/PermissionCatalog';
import { permissionToResponse } from '@TenshiJS/builtin/role/dtos/RoleDTO';
import { contentLanguageOf } from '@TenshiJS/utils/jsonUtils';

/* B10: the name and description for people (en, es) of a permission */

const base = { version: '1.0.0', description: 'x', enabledByDefault: true };
const info = { key: 'thing.manage', module: 'thing', description: 'Manage things', scoped: false, scope: 'organization' as const };

describe('permission texts', () => {
    it('defineModule accepts en/es texts and rejects the rest', () => {
        const texts = { en: { name: 'Manage things', description: 'Do it.' }, es: { name: 'Gestionar cosas' } };
        expect(() => defineModule({ ...base, name: 'texts_ok', permissions: [{ key: 'thing.manage', description: 'd', texts }] })).not.toThrow();
        expect(() => defineModule({ ...base, name: 'texts_fr', permissions: [{ key: 'thing.manage', description: 'd', texts: { fr: { name: 'x' } } as any }] })).toThrow(/texts/);
        expect(() => defineModule({ ...base, name: 'texts_long', permissions: [{ key: 'thing.manage', description: 'd', texts: { en: { name: 'x'.repeat(81) } } }] })).toThrow(/texts/);
        expect(() => defineModule({ ...base, name: 'texts_noname', permissions: [{ key: 'thing.manage', description: 'd', texts: { en: {} as any } }] })).toThrow(/texts/);
    });

    it('permissionTextsByKey indexes the declared texts by permission key', () => {
        const texts = { en: { name: 'Manage things' } };
        const byKey = permissionTextsByKey([{ key: 'thing.manage', description: 'd', texts }, { key: 'other.read', description: 'd' }] as any);
        expect(byKey.get('thing.manage')).toEqual(texts);
        expect(byKey.has('other.read')).toBe(false);
    });

    it('permissionToResponse answers the language asked, English by default, and null without texts', () => {
        const texts = { en: { name: 'Manage things', description: 'Do it.' }, es: { name: 'Gestionar cosas', description: 'Hazlo.' } };
        expect(permissionToResponse(info as any, texts, 'es')).toEqual(expect.objectContaining({ name: 'Gestionar cosas', description: 'Hazlo.', texts: { en: texts.en, es: texts.es } }));
        expect(permissionToResponse(info as any, texts)).toEqual(expect.objectContaining({ name: 'Manage things', description: 'Do it.' }));
        // Only English declared: Spanish falls back to it
        expect(permissionToResponse(info as any, { en: texts.en }, 'es').name).toBe('Manage things');
        const none = permissionToResponse(info as any);
        expect(none).toEqual(expect.objectContaining({ name: null, description: 'Manage things', texts: null, scope: 'organization' }));
        expect(contentLanguageOf('es-CR,es;q=0.9')).toBe('es');
    });
});
