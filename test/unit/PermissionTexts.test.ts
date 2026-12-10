import fs from 'fs';
import path from 'path';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { loadAppModules } from '@TenshiJS/app/Composition';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { defineModule } from '@TenshiJS/modules/defineModule';
import { permissionCatalog, permissionTextsByKey } from '@TenshiJS/rbac/PermissionCatalog';
import { permissionToResponse } from '@TenshiJS/builtin/role/dtos/RoleDTO';
import { textsOf } from '@TenshiJS/i18n/Texts';
import { SUPPORTED_LANGUAGES } from '@TenshiJS/i18n/Languages';

/*
    B10 + 2.1s: the name and description for people of a permission, in the five languages. The ones of Tenshi are in
    tenshi/data/json/i18n/permissions.<language>.json; an app module declares its own in defineModule (texts).
*/

const base = { version: '1.0.0', description: 'x', enabledByDefault: true };
const info = { key: 'thing.manage', module: 'thing', description: 'Manage things', scoped: false, scope: 'organization' as const };

/** Every permission of the modules of Tenshi (tenshi/builtin), without the ones the modules of an application declare. */
function declaredByTenshi() {
    loadAppModules();
    const folder = path.join(__dirname, '..', '..', 'tenshi', 'builtin');
    const files = fs.readdirSync(folder, { recursive: true }).map(String).filter(file => file.endsWith('Module.ts'));
    const names = new Set(files.map(file => /^ {4}name: "([a-z_]+)"/m.exec(fs.readFileSync(path.join(folder, file), 'utf8'))?.[1]));
    return moduleRegistry.permissions().filter(permission => names.has(permission.declaredBy));
}

describe('permission texts', () => {
    const config = ConfigManager.getInstance().getConfig();
    const languagesBefore = config.PREFERENCES.LANGUAGES;
    afterEach(() => { config.PREFERENCES.LANGUAGES = languagesBefore; });

    it('defineModule accepts texts in the five languages and rejects the rest', () => {
        const texts = {
            en: { name: 'Manage things', description: 'Do it.' }, es: { name: 'Gestionar cosas' }, 'pt-BR': { name: 'Gerenciar coisas' },
            'zh-CN': { name: '管理事物' }, ja: { name: 'ものの管理' },
        };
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

    it('every permission of Tenshi has its name and description in the files, and the files have no other permission', () => {
        const keys = permissionCatalog(declaredByTenshi()).map(entry => entry.key).sort();
        expect(keys.length).toBeGreaterThan(100);
        const inFile = [...new Set(Object.keys(textsOf('permissions', 'en')).map(key => key.replace(/\.(name|description)$/, '')))].sort();
        expect(inFile).toEqual(keys);
        const byKey = permissionTextsByKey(declaredByTenshi());
        for (const key of keys) {
            for (const language of SUPPORTED_LANGUAGES) {
                expect({ key, language, text: byKey.get(key)?.[language] }).toEqual({
                    key, language, text: { name: expect.stringMatching(/\S/), description: expect.stringMatching(/\S/) },
                });
                expect(byKey.get(key)![language]!.name.length).toBeLessThanOrEqual(80);
            }
        }
    });

    it('only the active languages are answered: a SaaS in one language has its texts in that one', () => {
        config.PREFERENCES.LANGUAGES = ['en', 'ja'];
        expect(Object.keys(permissionTextsByKey(declaredByTenshi()).get('organization.member_read')!)).toEqual(['en', 'ja']);
    });

    it('the texts an app module declares win over the files of Tenshi', () => {
        const texts = { en: { name: 'My own name' } };
        expect(permissionTextsByKey([{ key: 'organization.member_read', description: 'd', texts, declaredBy: 'app' }] as any).get('organization.member_read')).toEqual(texts);
    });

    it('permissionToResponse answers the language asked, English when it is missing, and null without texts', () => {
        const texts = { en: { name: 'Manage things', description: 'Do it.' }, ja: { name: 'ものの管理', description: '管理します。' } };
        const answer = permissionToResponse(info as any, texts, 'ja');
        expect(answer).toEqual(expect.objectContaining({ name: 'ものの管理', description: '管理します。' }));
        // "texts" has every active language; the ones the module did not write have the English text
        expect(Object.keys(answer.texts)).toEqual(['en', 'es', 'pt-BR', 'zh-CN', 'ja']);
        expect(answer.texts).toEqual(expect.objectContaining({ ...texts, 'zh-CN': texts.en }));
        expect(permissionToResponse(info as any, texts)).toEqual(expect.objectContaining({ name: 'Manage things', description: 'Do it.' }));
        // A language the module did not write: English
        expect(permissionToResponse(info as any, texts, 'pt-BR').name).toBe('Manage things');
        const none = permissionToResponse(info as any);
        expect(none).toEqual(expect.objectContaining({ name: null, description: 'Manage things', texts: null, scope: 'organization' }));
    });
});
