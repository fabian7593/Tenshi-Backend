import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { inflateRawSync } from 'zlib';
import { validateJsonSchema } from '@TenshiJS/ai/json/JsonSchema';
import type { DatasetDefinition } from '@TenshiJS/reports/DatasetDefinition';
import { checkDataset } from '@TenshiJS/reports/DatasetDefinition';
import type { DatasetView } from '@TenshiJS/reports/Datasets';
import { ReportPeriod, bucketOf, bucketsBetween, periodOf, previousRange, rangeOf, shiftOf } from '@TenshiJS/reports/ReportPeriods';
import { draftMessage, draftSchema, periodsNamed, readWrittenQuery, withDaysAsked, valuesNamed } from '@TenshiJS/reports/ReportDraft';
import { ReportQueryError, chartOf, describeDatasets, readReportQuery, reportQuerySchema, reportToolSchema } from '@TenshiJS/reports/ReportQuery';
import type { ReportResult } from '@TenshiJS/reports/ReportRunner';
import { answerForModel, rangeText, resultTitle, valueText } from '@TenshiJS/reports/ReportWords';
import { chartShapes, mainColor, niceScale } from '@TenshiJS/reports/files/ReportChart';
import { csvFile, sheetNames, xlsxFile } from '@TenshiJS/reports/files/SpreadsheetFile';
import { pptxFile } from '@TenshiJS/reports/files/SlidesFile';
import { pdfFile } from '@TenshiJS/reports/files/PdfFile';
import { blocksOf, brandOf, commonRange, rowsFor } from '@TenshiJS/reports/files/ReportDocument';
import { countryChoices, languageChoices } from '@TenshiJS/reports/ReportChoices';
import { AI_DATASETS } from '@TenshiJS/builtin/ai/reports/AIDatasets';
import { User } from '@TenshiJS/entity/User';
import '@TenshiJS/config/ConfigManager';

/* 3.1.25: the reports without a database: the days, what a query may say, how it is drawn and the files. */

const orders: DatasetView = {
    name: 'orders', label: 'Orders', description: 'The orders of the shop', reach: 'all', date: 'created',
    fields: [
        { name: 'created', label: 'Date', type: 'date' }, { name: 'state', label: 'State', type: 'choice', choices: [{ value: 'paid', label: 'Paid' }, { value: 'open', label: 'Not paid yet' }] },
        { name: 'total', label: 'Total', type: 'money' }, { name: 'items', label: 'Items', type: 'number' }, { name: 'seller', label: 'Seller', type: 'text' },
        { name: 'gift', label: 'Gift', type: 'boolean' },
    ].map(field => ({ choices: null, sensitive: false, definition: field as any, ...field })) as DatasetView['fields'],
    definition: {} as DatasetDefinition,
};
const read = (raw: unknown) => readReportQuery(raw, [orders], 1000);
const errorOf = (raw: unknown): ReportQueryError => {
    try {
        read(raw);
    } catch (error) {
        if (error instanceof ReportQueryError) return error;
        throw error;
    }
    throw new Error('It was read');
};

describe('the days of a report', () => {
    const zone = 'America/Costa_Rica';
    // 15 December 2026, 22:00 in Costa Rica; already the 16th in UTC
    const now = new Date('2026-12-16T04:00:00Z');

    it('are the ones of its clock, not the ones of the server', () => {
        expect(rangeOf('today', now, zone)).toEqual({ from: new Date('2026-12-15T06:00:00Z'), to: new Date('2026-12-16T06:00:00Z') });
        expect(rangeOf('today', now, 'UTC').from).toEqual(new Date('2026-12-16T00:00:00Z'));
        expect(rangeOf('this_month', now, zone).from).toEqual(new Date('2026-12-01T06:00:00Z'));
        expect(rangeOf('last_month', now, zone)).toEqual({ from: new Date('2026-11-01T06:00:00Z'), to: new Date('2026-12-01T06:00:00Z') });
        expect(rangeOf('last_12_months', now, zone).from).toEqual(new Date('2026-01-01T06:00:00Z'));
        expect(rangeOf('custom', now, zone, { from: '2026-12-01', to: '2026-12-03' })).toEqual({ from: new Date('2026-12-01T06:00:00Z'), to: new Date('2026-12-04T06:00:00Z') });
        expect(rangeOf('all', now, zone)).toEqual({ from: null, to: null });
    });

    it('compare the same days of the month before', () => {
        const before = previousRange('this_month', rangeOf('this_month', now, zone), zone);
        expect(before).toEqual({ from: new Date('2026-11-01T06:00:00Z'), to: new Date('2026-11-16T06:00:00Z') });
        expect(previousRange('last_7_days', rangeOf('last_7_days', now, zone), zone)).toEqual({ from: new Date('2026-12-02T06:00:00Z'), to: new Date('2026-12-09T06:00:00Z') });
        expect(previousRange('all', rangeOf('all', now, zone), zone)).toBeNull();
        // March has 31 days and February 28: the month before never runs into this one
        const march = new Date('2026-03-31T12:00:00Z');
        const february = previousRange('this_month', rangeOf('this_month', march, 'UTC'), 'UTC');
        expect(february?.to).toEqual(new Date('2026-03-01T00:00:00Z'));
    });

    it('know the weeks, from Monday, and the year before', () => {
        // 15 December 2026 is a Tuesday
        expect(rangeOf('this_week', now, zone)).toEqual({ from: new Date('2026-12-14T06:00:00Z'), to: new Date('2026-12-16T06:00:00Z') });
        expect(rangeOf('last_week', now, zone)).toEqual({ from: new Date('2026-12-07T06:00:00Z'), to: new Date('2026-12-14T06:00:00Z') });
        expect(rangeOf('last_year', now, zone)).toEqual({ from: new Date('2025-01-01T06:00:00Z'), to: new Date('2026-01-01T06:00:00Z') });
        // Monday and Tuesday are compared with the Monday and the Tuesday before
        expect(previousRange('this_week', rangeOf('this_week', now, zone), zone)).toEqual({ from: new Date('2026-12-07T06:00:00Z'), to: new Date('2026-12-09T06:00:00Z') });
        expect(previousRange('last_year', rangeOf('last_year', now, zone), zone)?.from).toEqual(new Date('2024-01-01T06:00:00Z'));
    });

    it('look back any number of days, weeks, months or years, with the one of today among them', () => {
        const from = (period: ReportPeriod) => rangeOf(period, now, zone);
        const tomorrow = new Date('2026-12-16T06:00:00Z');
        expect(from('last_45_days')).toEqual({ from: new Date('2026-11-01T06:00:00Z'), to: tomorrow });
        expect(from('last_2_weeks')).toEqual({ from: new Date('2026-12-07T06:00:00Z'), to: tomorrow });
        expect(from('last_3_months')).toEqual({ from: new Date('2026-10-01T06:00:00Z'), to: tomorrow });
        expect(from('last_2_years')).toEqual({ from: new Date('2025-01-01T06:00:00Z'), to: tomorrow });
        // The ones of the list are two of them
        expect(from('last_7_days')).toEqual({ from: new Date('2026-12-09T06:00:00Z'), to: tomorrow });
        expect(from('last_12_months')).toEqual({ from: new Date('2026-01-01T06:00:00Z'), to: tomorrow });
        // Compared with as many before
        expect(previousRange('last_3_months', from('last_3_months'), zone)).toEqual({ from: new Date('2026-07-01T06:00:00Z'), to: new Date('2026-09-16T06:00:00Z') });
        expect(previousRange('last_2_weeks', from('last_2_weeks'), zone)).toEqual({ from: new Date('2026-11-23T06:00:00Z'), to: new Date('2026-12-02T06:00:00Z') });
        expect(previousRange('last_45_days', from('last_45_days'), zone)).toEqual({ from: new Date('2026-09-17T06:00:00Z'), to: new Date('2026-11-01T06:00:00Z') });
    });

    it('take only a whole number inside the most of its unit', () => {
        expect(periodOf('last_45_days')).toBe('last_45_days');
        expect(periodOf('last_3_month')).toBe('last_3_months');
        expect(periodOf('last_month')).toBe('last_month');
        for (const wrong of ['last_0_days', 'last_-3_days', 'last_1.5_months', 'last_1000_days', 'last_21_years', 'last_3_hours', 'last_3_days; drop', 'someday', '']) expect(periodOf(wrong)).toBeNull();
    });

    it('go by day, week, month and year without holes', () => {
        expect(bucketOf(now, 'day', zone)).toBe('2026-12-15');
        expect(bucketOf(now, 'week', zone)).toBe('2026-12-14');
        expect(bucketOf(now, 'month', zone)).toBe('2026-12');
        expect(bucketsBetween('2026-11', '2027-02', 'month', 100)).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
        expect(bucketsBetween('2028-02-28', '2028-03-01', 'day', 100)).toEqual(['2028-02-28', '2028-02-29', '2028-03-01']);
        expect(bucketsBetween('2026-01-01', '2036-01-01', 'day', 1000)).toBeNull();
    });

    it('follow a change of hour inside the period', () => {
        // Madrid goes from +1 to +2 on 29 March 2026 at 01:00 UTC
        const shifts = shiftOf({ from: new Date('2026-03-01T00:00:00Z'), to: new Date('2026-04-30T00:00:00Z') }, 'Europe/Madrid', 'UTC', now);
        expect(shifts.map(shift => shift.minutes)).toEqual([60, 120]);
        expect(shifts[0].before).toEqual(new Date('2026-03-29T01:00:00Z'));
        expect(shiftOf({ from: null, to: null }, zone, 'UTC', now).map(shift => shift.minutes)).toEqual([-360]);
    });
});

describe('a query of the reports', () => {
    it('reads what a person or a model writes, and fills in the rest', () => {
        expect(read({ dataset: 'Orders', measures: ['SUM(total)'], groups: ['created:month', 'State'], period: 'this_month' })).toEqual({
            dataset: 'orders', title: '', measures: ['sum:total'], groups: ['created:month', 'state'], columns: [], filters: [], period: 'this_month', from: null, to: null,
            order: null, limit: null, chart: 'auto',
        });
        expect(read({ dataset: 'orders' }).measures).toEqual(['count']);
        expect(read({ dataset: 'orders', groups: 'created' }).groups).toEqual(['created:day']);
        expect(read({ dataset: 'orders', from: '2026-01-01' })).toMatchObject({ period: 'custom', from: '2026-01-01', to: null });
        expect(read({ dataset: 'orders', filters: [{ field: 'state', op: 'is', value: 'not paid yet' }] }).filters).toEqual([{ field: 'state', op: 'is', value: 'open' }]);
    });

    it('says which name is wrong and which ones there are', () => {
        expect(errorOf({ dataset: 'users' })).toMatchObject({ field: 'dataset', message: 'dataset: "users" is not one of: orders' });
        expect(errorOf({ dataset: 'orders', groups: ['city'] }).message).toContain('Its fields are: created, state, total, items, seller, gift');
        expect(errorOf({ dataset: 'orders', measures: ['sum:seller'] }).message).toContain('It works with: total, items');
        expect(errorOf({ dataset: 'orders', groups: ['total'] }).message).toContain('sum:total');
        expect(errorOf({ dataset: 'orders', period: 'someday' }).field).toBe('period');
        expect(read({ dataset: 'orders', period: 'last_45_days' }).period).toBe('last_45_days');
        expect(errorOf({ dataset: 'orders', period: 'last_9999_days' }).message).toContain('last_45_days');
        expect(errorOf({ dataset: 'orders', limit: 5000 }).fieldErrors).toEqual([expect.objectContaining({ field: 'limit', code: 'out_of_range' })]);
    });

    it.each([
        [{ dataset: 'orders; DROP TABLE users' }], [{ dataset: 'orders', groups: ['state`; DELETE FROM users; --'] }],
        [{ dataset: 'orders', measures: ['sum:total) FROM users; --'] }], [{ dataset: 'orders', measures: ['sleep:5'] }],
        [{ dataset: 'orders', columns: ['password'] }], [{ dataset: 'orders', order: { by: '(SELECT 1)', dir: 'asc' } }],
        [{ dataset: 'orders', order: { by: 'count', dir: 'asc; DROP TABLE users' } }], [{ dataset: 'orders', filters: [{ field: '1=1 OR state', op: 'is', value: 'paid' }] }],
        [{ dataset: 'orders', filters: [{ field: 'state', op: 'is OR 1=1', value: 'paid' }] }], [{ dataset: 'orders', from: "2026-01-01' OR '1'='1" }],
        [{ dataset: 'orders', limit: '10; DROP TABLE users' }], [{ dataset: 'orders', groups: ['__proto__'] }], [{ dataset: '__proto__' }],
        [{ dataset: 'orders', groups: ['created:constructor'] }], [['orders']], ['orders'], [null],
    ])('refuses what is not a name of the catalog: %j', raw => {
        expect(() => read(raw)).toThrow(ReportQueryError);
    });

    it('keeps the text of a filter as a value, whatever it says', () => {
        const value = "x' OR 1=1; DROP TABLE users; --";
        expect(read({ dataset: 'orders', filters: [{ field: 'seller', op: 'contains', value }] }).filters[0].value).toBe(value);
    });

    it('is drawn by its shape', () => {
        const chart = (raw: object) => chartOf(read({ dataset: 'orders', ...raw }));
        expect(chart({})).toBe('number');
        expect(chart({ groups: ['created:month'] })).toBe('line');
        expect(chart({ groups: ['created:month', 'state'] })).toBe('line');
        expect(chart({ groups: ['created:month'], chart: 'bar' })).toBe('bar');
        expect(chart({ groups: ['seller'] })).toBe('bar');
        expect(chart({ groups: ['seller'], measures: ['count', 'sum:total'] })).toBe('table');
        expect(chart({ groups: ['seller', 'state'] })).toBe('table');
        expect(chart({ columns: ['seller', 'total'] })).toBe('table');
        // What was asked when it makes sense; a line needs dates
        expect(chart({ groups: ['seller'], chart: 'line' })).toBe('bar');
    });

    it('offers a model closed lists, and a small one a short and forgiving tool', () => {
        const schema = reportQuerySchema([orders]);
        expect(validateJsonSchema({ dataset: 'orders', only: [], columns: [], measures: ['sum:total'], groups: ['seller'], period: 'all' }, schema)).toEqual([]);
        expect(validateJsonSchema({ dataset: 'orders', only: [], columns: [], measures: ['sum:password'], groups: [], period: 'all' }, schema)).not.toEqual([]);
        const tool = reportToolSchema([orders]);
        expect(validateJsonSchema({ dataset: 'orders', measures: ['sum(total)'] }, tool)).toEqual([]);
        expect(validateJsonSchema({ dataset: 'users' }, tool)).not.toEqual([]);
        expect(JSON.stringify(tool).length).toBeLessThan(2600);
        expect(describeDatasets([orders])).toContain('state: State (choice; values: paid = Paid, open = Not paid yet)');
    });
});

describe('a column that keeps a code people know by a name', () => {
    const person = (language: 'es' | 'en') => ({ userId: 'u', role: null, isAdmin: true, organizationId: null, language });

    it('is a list of names: the countries, in the language of the person', async () => {
        const list = await countryChoices(person('es'));
        expect(list).toHaveLength(250);
        expect(list).toContainEqual({ value: 'DE', label: 'Alemania' });
        expect(list.some(choice => ['EU', 'XX', 'SU', 'ZZ'].includes(choice.value) || choice.label === choice.value)).toBe(false);
        expect((await languageChoices()).map(choice => choice.label)).toContain('Español');
    });

    it('is found by its name or its code, is not written whole to a model, and a word of the question is not a country', async () => {
        const country = { name: 'country', label: 'País', type: 'choice', choices: await countryChoices(person('es')), sensitive: false, definition: {} as any } as DatasetView['fields'][number];
        const accounts = { ...orders, name: 'accounts', label: 'Cuentas', fields: [...orders.fields, country] };
        for (const value of ['Costa Rica', 'costa rica', 'CR']) {
            expect(readReportQuery({ dataset: 'accounts', measures: ['count'], filters: [{ field: 'country', op: 'is', value }] }, [accounts], 1000).filters[0].value).toBe('CR');
        }
        expect(JSON.stringify(reportQuerySchema([accounts]))).not.toContain('country:');
        expect(describeDatasets([accounts])).toContain('country: País (choice; values: the name or the code, like AF = Afganistán)');
        expect(valuesNamed('¿Cuál es el país de cada cuenta?', [accounts])).toEqual([]);
        expect(valuesNamed('Cuentas de Costa Rica', [accounts])).toEqual(['accounts has "country:CR" (Costa Rica)']);
    });
});

describe('a query written by a model', () => {
    const written = (raw: Record<string, unknown>) => readWrittenQuery({ dataset: 'orders', period: 'all', ...raw }, [orders], 1000);

    it('reads the values of a closed list as filters', () => {
        expect(read({ dataset: 'orders', only: ['state:paid', 'state:open'] }).filters).toEqual([{ field: 'state', op: 'is', value: ['paid', 'open'] }]);
        expect(errorOf({ dataset: 'orders', only: ['paid'] }).message).toContain('status:active');
        expect(() => written({ only: ['state:lost'] })).toThrow(ReportQueryError);
    });

    it('puts the slips of a small one right', () => {
        // The date of this data has another name
        expect(written({ measures: ['count'], groups: ['date:month'] }).groups).toEqual(['created:month']);
        // A field next to a count: by that field. With a date or three fields, a list of rows
        expect(written({ measures: ['count'], columns: ['seller'] })).toMatchObject({ measures: ['count'], groups: ['seller'], columns: [] });
        expect(written({ measures: ['sum:total'], columns: ['seller', 'total'] })).toMatchObject({ measures: ['sum:total'], groups: ['seller'] });
        expect(written({ measures: ['count'], columns: ['seller', 'created'] })).toMatchObject({ measures: [], groups: [], columns: ['seller', 'created'] });
        expect(written({ columns: ['state'] })).toMatchObject({ measures: ['count'], groups: ['state'], columns: [] });
        expect(written({ columns: ['seller'] })).toMatchObject({ measures: [], columns: ['seller'] });
        // One month by month is one number, not a line of one point
        expect(written({ measures: ['count'], groups: ['created:month'], period: 'this_month' }).groups).toEqual([]);
        expect(written({ measures: ['count'], groups: ['created:day'], period: 'this_month' }).groups).toEqual(['created:day']);
    });

    it('is still checked as any other', () => {
        expect(() => written({ measures: ['sum:password'] })).toThrow(ReportQueryError);
        expect(() => readWrittenQuery({ dataset: 'users' }, [orders], 1000)).toThrow(ReportQueryError);
        expect(() => readWrittenQuery(null, [orders], 1000)).toThrow(ReportQueryError);
        expect(() => readWrittenQuery({ dataset: 'orders', limit: 5000 }, [orders], 1000)).toThrow(ReportQueryError);
    });

    it('is told the values and the fields that the question names', () => {
        expect(valuesNamed('How many orders were paid?', [orders])).toEqual(['orders has "state:paid" (Paid)']);
        expect(valuesNamed('Which ones are not paid yet?', [orders])).toContain('orders has "state:open" (Not paid yet)');
        expect(valuesNamed('How many orders by seller?', [orders])).toEqual([]);
        const japanese = { ...orders, fields: orders.fields.map(field => (field.name === 'state' ? { ...field, choices: [{ value: 'paid', label: '支払い済み' }] } : field)) };
        expect(valuesNamed('支払い済みの注文はいくつ？', [japanese])).toEqual(['orders has "state:paid" (支払い済み)']);

        const current = read({ dataset: 'orders', measures: ['sum:total'], groups: ['created:week'], only: ['state:paid'], filters: [{ field: 'items', op: 'gt', value: 3 }] });
        const message = draftMessage('split it by seller', current, [orders], 'English');
        // What is of a closed list goes back where a model writes it, so the next change does not lose it
        expect(message).toContain('"only":["state:paid"]');
        expect(message).toContain('{"field":"items","op":"gt","value":3}');
        expect(message).toContain('"seller" (Seller)');
        expect(draftMessage('How many?', null, [orders], 'Spanish')).toBe('The question:\nHow many?\n\nWrite "title" in Spanish.');
    });

    it('the code reads the number of the time in the question, in any language, and the model is told its name', () => {
        const named: [string, string[]][] = [
            ['Credits by week in the last 3 months', ['last_3_months']], ['a 90-day view of the orders', ['last_90_days']], ['the past two weeks', ['last_2_weeks']],
            ['Créditos por día en los últimos 45 días', ['last_45_days']], ['ventas de los 3 últimos meses', ['last_3_months']], ['los últimos dos años', ['last_2_years']],
            ['pedidos dos últimos três meses', ['last_3_months']], ['過去3か月の売上', ['last_3_months']], ['最近45天的订单', ['last_45_days']], ['最近两个月', ['last_2_months']],
            // Nothing that is not a count of days, weeks, months or years up to today
            ['the top 5 sellers of this month', []], ['orders of 15 December 2026', []], ['ventas del último mes', []], ['2025年12月の売上', []], ['the last 24 hours', []], ['999 years of orders', []],
        ];
        for (const [question, periods] of named) expect([question, periodsNamed(question)]).toEqual([question, periods]);
        expect(draftMessage('Orders of the last 45 days', null, [orders], 'English')).toContain('"last_45_days"');
        const value = { wants: 'x', answerable: true, dataset: 'orders', only: [], columns: [], measures: ['count'], groups: [], period: 'last_45_days', from: null, to: null, limit: null, chart: 'auto', title: 'x' };
        expect(validateJsonSchema(value, draftSchema([orders]))).not.toEqual([]);
        expect(validateJsonSchema(value, draftSchema([orders], ['last_45_days']))).toEqual([]);
    });

    it('two days in the question are its period, and a period that moves is never frozen', () => {
        const days = { from: '2026-12-01', to: null };
        expect(withDaysAsked({ period: 'last_12_months', ...days }, 'Orders since December 1').period).toBe('custom');
        expect(withDaysAsked({ period: 'last_30_days', ...days }, 'Orders of the last 30 days').period).toBe('last_30_days');
        expect(withDaysAsked({ period: 'this_month', ...days }, 'The 5 best sellers this month').period).toBe('this_month');
        expect(withDaysAsked({ period: 'all', ...days }, 'Orders by month').period).toBe('all');
        expect(withDaysAsked({ period: 'all', from: null, to: null }, 'The last 5 orders').period).toBe('all');
        // The two days are always written, so a small model does not leave them out
        expect(draftSchema([orders]).required).toEqual(expect.arrayContaining(['from', 'to']));
    });

    it('says first what the person wants and whether the data has it', () => {
        const schema = draftSchema([orders]);
        expect(Object.keys(schema.properties ?? {}).slice(0, 3)).toEqual(['wants', 'answerable', 'dataset']);
        const value = { wants: 'How many', answerable: true, dataset: 'orders', only: [], columns: [], measures: ['count'], groups: [], period: 'all', from: null, to: null, limit: null, chart: 'auto', title: 'Orders' };
        expect(validateJsonSchema(value, schema)).toEqual([]);
        expect(validateJsonSchema({ ...value, only: ['state:lost'] }, schema)).not.toEqual([]);
    });
});

describe('the declaration of a dataset', () => {
    const good: DatasetDefinition = {
        name: 'orders', entity: User, scope: 'company', permission: 'order.get_all', label: 'Orders', description: 'The orders', date: 'created',
        fields: [{ name: 'created', label: 'Date', type: 'date', column: 'created_date' }],
    };
    it('is checked when the application starts', () => {
        expect(() => checkDataset(good)).not.toThrow();
        expect(() => checkDataset({ ...good, name: 'My Orders' })).toThrow();
        expect(() => checkDataset({ ...good, permission: undefined })).toThrow(/permission/);
        expect(() => checkDataset({ ...good, date: 'other' })).toThrow();
        expect(() => checkDataset({ ...good, fields: [...good.fields, { name: 'total', label: 'Total', type: 'money', column: 'total' }] })).toThrow(/currency/);
        expect(() => checkDataset({ ...good, fields: [...good.fields, { name: 'x', label: 'X', type: 'text', of: 'nobody', column: 'name' }] })).toThrow();
    });
});

const column = (key: string, role: 'group' | 'measure' | 'field' | 'currency', type: string, label: string | null, grain: string | null = null) =>
    ({ key, role, type, label, operation: role === 'measure' ? (key.includes(':') ? key.split(':')[0] : 'count') : null, grain }) as ReportResult['columns'][number];
const resultOf = (given: Partial<ReportResult> & Pick<ReportResult, 'columns' | 'rows' | 'chart'>): ReportResult => ({
    query: read({ dataset: 'orders' }), dataset: { name: 'orders', label: 'Orders' }, reach: 'all', previous: null, range: { from: '2026-12-01', to: '2026-12-15' }, zone: 'UTC',
    truncated: false, ...given,
});
const bySeller = resultOf({
    chart: 'bar', columns: [column('seller', 'group', 'text', 'Seller'), column('sum:total', 'measure', 'money', 'Total'), column('currency', 'currency', 'currency', null)],
    rows: [['=HYPERLINK("http://evil.example","x")', 150050, 'USD'], ['Ana & "Luis" <b>', 5000, 'JPY'], [null, 1234567, 'KWD']],
});
const byMonth = resultOf({
    chart: 'line', columns: [column('created:month', 'group', 'date', 'Date', 'month'), column('count', 'measure', 'number', null)],
    rows: [['2026-10', 4], ['2026-11', 0], ['2026-12', 11]],
});
const one = resultOf({ chart: 'number', columns: [column('sum:items', 'measure', 'number', 'Items')], rows: [[1234]], previous: [[1000]] });

/** The files inside a ZIP of ours. */
function unzip(bytes: Buffer): Map<string, string> {
    const files = new Map<string, string>();
    for (let at = 0; bytes.readUInt32LE(at) === 0x04034b50;) {
        const [packed, name] = [bytes.readUInt32LE(at + 18), bytes.readUInt16LE(at + 26)];
        const start = at + 30 + name;
        files.set(bytes.subarray(at + 30, start).toString('ascii'), inflateRawSync(bytes.subarray(start, start + packed)).toString('utf8'));
        at = start + packed;
    }
    return files;
}

describe('an answer in the words of a person', () => {
    it('writes the amounts with their currency, the days and the titles', () => {
        expect(valueText(bySeller, bySeller.rows[0], 1, 'en')).toBe('$1,500.50');
        expect(valueText(bySeller, bySeller.rows[1], 1, 'en')).toBe('¥5,000');
        expect(valueText(bySeller, bySeller.rows[2], 0, 'es')).toBe('Sin dato');
        expect(valueText(byMonth, byMonth.rows[0], 0, 'es')).toBe('oct 2026');
        expect(rangeText({ from: '2026-12-01', to: '2026-12-15' }, 'en')).toBe('Dec 1, 2026 – Dec 15, 2026');
        expect(rangeText({ from: null, to: null }, 'es')).toBe('Desde el inicio');
        expect(resultTitle(bySeller, 'es')).toBe('Total, por Seller');
        expect(resultTitle(byMonth, 'en')).toBe('Orders, by Date');
    });

    it('is short for a model, and says what is missing', () => {
        const answer = answerForModel({ ...bySeller, reach: 'own', rows: Array.from({ length: 60 }, (_item, index) => [`Seller ${index}`, 100, 'USD']) }, 'en') as any;
        expect(answer.rows).toHaveLength(40);
        expect(answer.rows[0]).toEqual({ Seller: 'Seller 0', Total: '$1.00' });
        expect(answer.note).toContain('first 40 rows');
        expect(answer.note).toContain('may not see the others');
        expect(answerForModel(one, 'en')).toMatchObject({ rows: [{ Items: '1,234' }], period_before: [{ Items: '1,000' }] });
    });
});

describe('the files of the reports', () => {
    it('never let a text run as a formula', () => {
        const csv = csvFile({ title: 'x', result: bySeller }, 'en').toString('utf8');
        expect(csv.charCodeAt(0)).toBe(0xfeff);
        const lines = csv.slice(1).split('\r\n');
        expect(lines[0]).toBe('Seller,Total,Currency');
        expect(lines[1]).toBe('"\'=HYPERLINK(""http://evil.example"",""x"")",1500.50,USD');
        expect(lines[2]).toBe('"Ana & ""Luis"" <b>",5000,JPY');
        expect(lines[3]).toBe(',1234.567,KWD');
        const sheet = unzip(xlsxFile([{ title: 'Sellers', result: bySeller }], 'en')).get('xl/worksheets/sheet1.xml') as string;
        expect(sheet).not.toContain('<f>');
        expect(sheet).toContain('t="inlineStr"><is><t xml:space="preserve">=HYPERLINK(&quot;http://evil.example&quot;,&quot;x&quot;)</t>');
        expect(sheet).toContain('<v>1500.5</v>');
        expect(sheet).toContain('Ana &amp; &quot;Luis&quot; &lt;b&gt;');
    });

    it('name each sheet as Excel accepts', () => {
        expect(sheetNames(['Sales: by/day?', 'Sales  by day', '', "'x'", 'A very long title that does not fit in one sheet', 'A very long title that does not fit in another'])).toEqual(
            ['Sales by day', 'Sales by day 2', 'Sheet 3', 'x', 'A very long title that does not', 'A very long title that does n 2']);
    });

    it('draw a scale from 0 with clean numbers', () => {
        expect(niceScale(11, true)).toEqual({ top: 15, ticks: [0, 5, 10, 15] });
        expect(niceScale(3, true)).toEqual({ top: 3, ticks: [0, 1, 2, 3] });
        expect(niceScale(0, true)).toEqual({ top: 1, ticks: [0, 1] });
        expect(mainColor('#1a7f5a')).toBe('#1a7f5a');
        // A color nobody would see on paper, or that is not one
        expect(mainColor('#ffff99')).toBe('#257de0');
        expect(mainColor('red; x')).toBe('#257de0');
    });

    it('keep every shape inside its box', () => {
        const box = { x: 50, y: 100, w: 495, h: 190 };
        for (const result of [bySeller, byMonth, one]) {
            const shapes = chartShapes(result, box, (row, index) => valueText(result, row, index, 'en'), 'en', null) ?? [];
            expect(shapes.length).toBeGreaterThan(0);
            for (const shape of shapes) {
                const points = shape.kind === 'line' || shape.kind === 'area' ? shape.points : [[shape.x, shape.y] as [number, number], ...(shape.kind === 'rect' || shape.kind === 'text' ? [[shape.x + shape.w, shape.y] as [number, number]] : [])];
                for (const [x, y] of points) {
                    expect(x).toBeGreaterThanOrEqual(box.x - 0.01);
                    expect(x).toBeLessThanOrEqual(box.x + box.w + 12);
                    expect(y).toBeGreaterThanOrEqual(box.y - 0.01);
                    expect(y).toBeLessThanOrEqual(box.y + box.h + 0.01);
                }
            }
        }
    });

    it('draw one date alone as a column: a line needs two', () => {
        const box = { x: 50, y: 100, w: 495, h: 190 };
        const alone = { ...byMonth, rows: byMonth.rows.slice(0, 1) };
        const color = mainColor(null);
        const drawn = (result: ReportResult) => (chartShapes(result, box, (row, index) => valueText(result, row, index, 'en'), 'en', null) ?? []).filter(shape => shape.kind === 'rect' && shape.color === color);
        expect(alone.chart).toBe('line');
        expect(drawn(alone)).toHaveLength(1);
        expect(drawn(byMonth)).toHaveLength(0);
    });

    it('keep the last rows of a long period, and the first ones of anything else', () => {
        const rows = Array.from({ length: 45 }, (_item, index) => [`day ${index + 1}`, index]);
        const last = rowsFor({ ...byMonth, rows }, 31);
        expect(last.left).toBe('words.last_rows');
        expect([last.rows.length, last.rows[0][0], last.rows[30][0]]).toEqual([31, 'day 15', 'day 45']);
        const first = rowsFor({ ...bySeller, rows }, 31);
        expect([first.left, first.rows[0][0]]).toEqual(['words.first_rows', 'day 1']);
        // The database cut it: the last rows here are not the last days
        expect(rowsFor({ ...byMonth, rows, truncated: true }, 31)).toEqual({ rows: rows.slice(0, 31), left: 'words.first_rows' });
        expect(rowsFor({ ...byMonth, rows: rows.slice(0, 3) }, 31)).toEqual({ rows: rows.slice(0, 3), left: null });
    });

    it('make a PDF and a presentation in every language', async () => {
        const items = [{ title: 'Ventas <por> persona', result: bySeller }, { title: 'Pedidos', result: byMonth }, { title: 'Artículos', result: one },
                       { title: 'Nada', result: { ...byMonth, rows: [] } }, { title: 'Filas', result: { ...bySeller, chart: 'table' as const } }];
        const report = { title: 'Uso de la IA', owner: 'Café & Cía', accent: '#1a7f5a', date: new Date('2026-12-15T12:00:00Z'), zone: 'UTC', items };
        for (const language of ['en', 'es', 'pt-BR', 'ja', 'zh-CN'] as const) {
            const slides = unzip(pptxFile({ ...report, language }));
            expect([...slides.keys()].filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))).toHaveLength(6);
            expect(slides.get('ppt/slides/slide2.xml')).toContain('Ventas &lt;por&gt; persona');
            expect(slides.get('ppt/slides/slide1.xml')).toContain('Café &amp; Cía');
        }
        const pdf = await pdfFile({ ...report, language: 'es' });
        expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
        expect(pdf.length).toBeGreaterThan(2000);
    });

    it('carry the brand of the company: its logo, or its letter in its color', async () => {
        const base = { title: 'El equipo', owner: 'panadería Luna', accent: '#1a7f5a', language: 'es' as const, date: new Date('2026-12-15T12:00:00Z'), zone: 'UTC',
                       items: [{ title: 'Pedidos', result: byMonth }] };
        // A PNG of one pixel: the brand says 300 x 100, so in a box it keeps that shape
        const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
        const logo = { bytes, type: 'png' as const, width: 300, height: 100 };
        expect(brandOf({ ...base, logo }).logoIn(60, 60)).toEqual({ w: 60, h: 20 });
        expect(brandOf({ ...base, logo: { ...logo, width: 0 } }).logoIn(60, 60)).toBeNull();
        expect(brandOf(base)).toEqual(expect.objectContaining({ color: '#1a7f5a', letter: 'P' }));
        expect(brandOf({ ...base, owner: '  ' }).letter).toBe('·');

        const [withLogo, withLetter] = [unzip(pptxFile({ ...base, logo })), unzip(pptxFile(base))];
        expect(withLogo.has('ppt/media/logo.png')).toBe(true);
        expect(withLogo.get('[Content_Types].xml')).toContain('Extension="png"');
        expect([...withLetter.keys()].some(name => name.startsWith('ppt/media/'))).toBe(false);
        expect(withLetter.get('ppt/slides/slide1.xml')).toContain('<a:t>P</a:t>');
        // The color of the company, in the file itself
        expect(withLetter.get('ppt/slides/slide1.xml')?.toLowerCase()).toContain('1a7f5a');
        const [pdfLogo, pdfLetter] = [await pdfFile({ ...base, logo }), await pdfFile(base)];
        expect(pdfLogo.includes('/Subtype /Image')).toBe(true);
        expect(pdfLetter.includes('/Subtype /Image')).toBe(false);
    });

    it('say who made them, unless the company has its own brand whole', () => {
        const base = { title: 'El equipo', owner: 'Luna', accent: null, language: 'es' as const, date: new Date('2026-12-15T12:00:00Z'), zone: 'UTC', items: [{ title: 'Pedidos', result: byMonth }] };
        const textOf = (files: Map<string, string>) => [...files.values()].join('');
        expect(textOf(unzip(pptxFile({ ...base, madeWith: 'Acme Desk' })))).toContain('Acme Desk');
        expect(textOf(unzip(pptxFile({ ...base, madeWith: null })))).not.toContain('Acme Desk');
    });

    it('put the numbers in a row and two short charts side by side, in their order', () => {
        const write = () => () => 'Ana';
        const short = resultOf({ chart: 'bar', columns: [column('seller', 'group', 'text', 'Seller'), column('count', 'measure', 'number', null)], rows: [['Ana', 3], ['Luis', 1]] });
        const report = { title: 'x', owner: 'x', accent: null, language: 'en' as const, date: new Date(), zone: 'UTC',
                         items: [one, one, one, short, short, byMonth, { ...short, chart: 'table' as const }].map((result, index) => ({ title: String(index), result })) };
        const blocks = blocksOf(report, 300, { numbers: 2, bars: 6 }, write);
        expect(blocks.map(block => [block.kind, 'items' in block ? block.items.map(item => item.title).join() : block.item.title])).toEqual([
            ['numbers', '0,1'], ['numbers', '2'], ['pair', '3,4'], ['chart', '5'], ['table', '6'],
        ]);
        // The days are said once when every chart has the same ones
        expect(commonRange(report)).not.toBeNull();
        expect(commonRange({ ...report, items: [...report.items, { title: 'y', result: resultOf({ ...byMonth, range: { from: '2026-01-01', to: '2026-12-15' } }) }] })).toBeNull();
    });
});

describe('The uses of the AI', () => {
    const filesOf = (folder: string): string[] => readdirSync(folder, { withFileTypes: true })
        .flatMap(entry => (entry.isDirectory() ? filesOf(join(folder, entry.name)) : entry.name.endsWith('.ts') ? [join(folder, entry.name)] : []));

    it('have a name for the reports, every one that the code writes', () => {
        const said = new Set<string>();
        for (const folder of ['ai', 'embeddings', 'builtin/ai', 'builtin/customer_chat', 'builtin/rag', 'builtin/reports']) {
            for (const file of filesOf(join(process.cwd(), 'tenshi', folder))) {
                // The examples of the comments are not uses
                const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
                for (const [, use] of code.matchAll(/purpose: *["'`]([a-z_-]+)(?=["'`:])/g)) said.add(use);
            }
        }
        for (const dataset of AI_DATASETS) {
            const named = dataset.fields.find(field => field.name === 'purpose')?.choices;
            const names = Array.isArray(named) ? named.map(choice => choice.value) : [];
            expect([...said].filter(use => !names.includes(use))).toEqual([]);
        }
        expect(said.has('customer_chat')).toBe(true);
    });
});
