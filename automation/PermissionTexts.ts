import { activeLanguages } from '../tenshi/i18n/ActiveLanguages';
import { Language, SUPPORTED_LANGUAGES } from '../tenshi/i18n/Languages';

/*
    The names and descriptions for people of the permissions of a generated module (GET /permissions, the screen of the roles),
    written in its defineModule in English and in every active language of the project (PREFERENCES.LANGUAGES).

    - The CRUD of a table is written by the generator in the five languages when the spec gives the plural noun of the table in
      that language ("labels": { "en": "orders", "es": "pedidos" }); English takes it from the name of the table.
    - An extra endpoint or permission takes its "texts" of the spec: { "es": { "name": "...", "description": "..." } }.
    - A language without its text has the English one under the comment "TODO translate": the module works from the first day
      and the pending translations are found with one search.
*/

/** A name and a description for people. */
export interface PermissionTextSpec { name: string; description: string }

/** The texts the spec gives, by language. */
export type PermissionTextsSpec = Partial<Record<Language, PermissionTextSpec>>;

/** The plural noun of a table by language ("orders", "pedidos", "订单"). */
export type LabelsSpec = Partial<Record<Language, string>>;

/** The mark of a text nobody translated yet. */
export const TRANSLATE_MARK = 'TODO translate';

/** The longest name defineModule accepts. */
const MAX_NAME = 80;

type CrudTexts = Record<'CREATE' | 'UPDATE' | 'DELETE' | 'GET_BY_ID' | 'GET_ALL', [name: string, description: string]>;

/** The texts of the CRUD of a table; {x} is its plural noun. The same patterns as tenshi/data/json/i18n/permissions.<language>.json. */
const CRUD_TEXTS: Readonly<Record<Language, CrudTexts>> = Object.freeze({
    en: {
        CREATE: ['Create {x}', 'Create {x}.'], UPDATE: ['Edit {x}', 'Change the data of the {x}.'], DELETE: ['Delete {x}', 'Delete {x}.'],
        GET_BY_ID: ['Open {x}', 'See the detail of the {x}.'], GET_ALL: ['See {x}', 'See the list of {x}.'],
    },
    es: {
        CREATE: ['Crear {x}', 'Crear {x}.'], UPDATE: ['Editar {x}', 'Cambiar los datos de {x}.'], DELETE: ['Eliminar {x}', 'Eliminar {x}.'],
        GET_BY_ID: ['Abrir {x}', 'Ver el detalle de {x}.'], GET_ALL: ['Ver {x}', 'Ver la lista de {x}.'],
    },
    'pt-BR': {
        CREATE: ['Criar {x}', 'Criar {x}.'], UPDATE: ['Editar {x}', 'Mudar os dados de {x}.'], DELETE: ['Excluir {x}', 'Excluir {x}.'],
        GET_BY_ID: ['Abrir {x}', 'Ver os detalhes de {x}.'], GET_ALL: ['Ver {x}', 'Ver a lista de {x}.'],
    },
    'zh-CN': {
        CREATE: ['创建{x}', '创建{x}。'], UPDATE: ['编辑{x}', '更改{x}的信息。'], DELETE: ['删除{x}', '删除{x}。'],
        GET_BY_ID: ['查看{x}详情', '查看{x}的详细信息。'], GET_ALL: ['查看{x}', '查看{x}列表。'],
    },
    ja: {
        CREATE: ['{x}の作成', '{x}を作成できます。'], UPDATE: ['{x}の編集', '{x}の情報を変更できます。'], DELETE: ['{x}の削除', '{x}を削除できます。'],
        GET_BY_ID: ['{x}詳細の閲覧', '{x}の詳細を確認できます。'], GET_ALL: ['{x}の閲覧', '{x}の一覧を確認できます。'],
    },
});

/** What a limit of the plan counts, by period; {x} is the plural noun of what it counts. */
const LIMIT_TEXTS: Readonly<Record<Language, Record<'day' | 'week' | 'month' | 'lifetime', string>>> = Object.freeze({
    en: {
        day: 'How many {x} can be created each day.', week: 'How many {x} can be created each week.', month: 'How many {x} can be created each month.',
        lifetime: 'How many {x} there can be at the same time.',
    },
    es: {
        day: 'La cantidad de {x} que se pueden crear cada día.', week: 'La cantidad de {x} que se pueden crear cada semana.',
        month: 'La cantidad de {x} que se pueden crear cada mes.', lifetime: 'La cantidad de {x} que puede haber al mismo tiempo.',
    },
    'pt-BR': {
        day: 'A quantidade de {x} que se pode criar por dia.', week: 'A quantidade de {x} que se pode criar por semana.',
        month: 'A quantidade de {x} que se pode criar por mês.', lifetime: 'A quantidade de {x} que pode existir ao mesmo tempo.',
    },
    'zh-CN': { day: '每天可创建的{x}数量。', week: '每周可创建的{x}数量。', month: '每月可创建的{x}数量。', lifetime: '可同时拥有的{x}数量。' },
    ja: { day: '1日に作成できる{x}の数です。', week: '1週間に作成できる{x}の数です。', month: '1か月に作成できる{x}の数です。', lifetime: '同時に保持できる{x}の数です。' },
});

/** "markAsDone", "MARK_AS_DONE" or "order.mark_done" as words: "mark as done", "order mark done". */
export function words(name: string): string {
    return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[._-]+/g, ' ').trim().toLowerCase();
}

const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The texts of one action of the CRUD of a table whose English plural noun is [noun], in the languages the spec gives a label. */
export function crudTexts(action: keyof CrudTexts, noun: string, labels: LabelsSpec = {}): PermissionTextsSpec {
    const texts: PermissionTextsSpec = {};
    for (const language of SUPPORTED_LANGUAGES) {
        const label = labels[language] ?? (language === 'en' ? noun : undefined);
        if (label === undefined) continue;
        const [name, description] = CRUD_TEXTS[language][action];
        texts[language] = { name: name.split('{x}').join(label), description: description.split('{x}').join(label) };
    }
    return texts;
}

/** The name and the description of a limit of the plan that counts [noun] (English, plural), in the languages the spec gives a label. */
export function limitTexts(period: 'day' | 'week' | 'month' | 'lifetime', noun: string, labels: LabelsSpec = {}): PermissionTextsSpec {
    const texts: PermissionTextsSpec = {};
    for (const language of SUPPORTED_LANGUAGES) {
        const label = labels[language] ?? (language === 'en' ? noun : undefined);
        if (label !== undefined) texts[language] = { name: sentence(label), description: LIMIT_TEXTS[language][period].split('{x}').join(label) };
    }
    return texts;
}

/** The texts of a permission of the spec: the ones it gives, and English from its description or its [name] when it has none. */
export function declaredTexts(name: string, description: string, given: PermissionTextsSpec = {}): PermissionTextsSpec {
    const title = sentence(words(name));
    const text = description !== '' ? `${sentence(description.replace(/\.$/, ''))}.` : `${title}.`;
    return { en: { name: title, description: text }, ...given };
}

/**
 * The "texts: {...}" of a permission of defineModule, as lines of code: English, then the other [languages] (the active ones of the
 * project by default). A language without its text has the English one under the comment TODO translate.
 */
export function permissionTextLines(texts: PermissionTextsSpec, languages: Language[] = activeLanguages()): string[] {
    const english = texts.en ?? Object.values(texts)[0] ?? { name: '', description: '' };
    const line = (language: Language, text: PermissionTextSpec): string =>
        `    ${/^[a-z]+$/.test(language) ? language : JSON.stringify(language)}: { name: ${JSON.stringify(text.name.slice(0, MAX_NAME))}, description: ${JSON.stringify(text.description)} },`;
    const lines = ['texts: {', line('en', english)];
    for (const language of languages.filter(item => item !== 'en')) {
        const own = texts[language];
        if (own) lines.push(line(language, own));
        else lines.push(`    // ${TRANSLATE_MARK}`, line(language, english));
    }
    return [...lines, '},'];
}
