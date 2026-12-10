import fs from 'fs';
import os from 'os';
import path from 'path';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { extractText } from '@TenshiJS/extraction/TextExtractor';
import { Language } from '@TenshiJS/i18n/Languages';
import { textsOf } from '@TenshiJS/i18n/Texts';
import { languagesWithoutFont, pdfLanguageOf, receiptFontProblems, receiptFontWarnings } from '@TenshiJS/payments/ReceiptFonts';
import { receiptPdf } from '@TenshiJS/payments/ReceiptPdf';
import { ReceiptView } from '@TenshiJS/payments/Receipts';
import { WESTERN_CHARACTERS, testFont } from '../support/testFont';

/*
    2.1s: the fonts of the receipt PDF (PAYMENTS.RECEIPTS.FONTS). With a font the PDF is in Chinese or Japanese; without one it is in
    the default language (never empty boxes), the log says it the first time and the doctor before that, and a file that is not a
    font stops the start with what to do.
*/

const config = ConfigManager.getInstance().getConfig();
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-fonts-'));
const before = { fonts: config.PAYMENTS.RECEIPTS.FONTS, languages: config.PREFERENCES.LANGUAGES, fallback: config.SERVER.DEFAULT_LANGUAGE };

const receipt = (language: Language, extra: Partial<ReceiptView> = {}): ReceiptView => ({
    id: 8, version: 1, number: 'R-2026-000123', issued_at: '2026-03-04T15:00:00.000Z', language, currency: 'USD',
    seller: { name: 'Acme Inc.', tax_id: '3-101-123456', address: ['San José, CR'], email: 'billing@acme.example' },
    buyer: { name: 'Peña', tax_id: null, address: [], email: 'pena@example.com' },
    lines: [{ description: '专业版（月付）', quantity: 1, amount: 900, what: { kind: 'plan', name: 'Pro', interval: 'month', credits: null } }], discount: 0, credit_applied: 0, total: 900,
    payment: { id: 41, reference: 'PAY-7F3K9Q2M', provider: 'stripe', provider_payment_id: 'pi_1', method: { brand: 'visa', last4: '4242' } },
    refunds: [], refunded_total: 0, ...extra,
});

/** A font with the characters of the receipts of [language], saved in the folder of this test. */
function fontOf(language: 'zh-CN' | 'ja'): string {
    const file = path.join(folder, `${language}.ttf`);
    fs.writeFileSync(file, testFont(WESTERN_CHARACTERS + Object.values(textsOf('receipts', language)).join('') + '年月日专业版（付）￥'));
    return file;
}

afterEach(() => {
    config.PAYMENTS.RECEIPTS.FONTS = before.fonts;
    config.PREFERENCES.LANGUAGES = before.languages;
    config.SERVER.DEFAULT_LANGUAGE = before.fallback;
});
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));

describe('the PDF of a receipt in Chinese and Japanese', () => {
    it('with a font it is in the language of the person: titles, date, card and refund', async () => {
        config.PAYMENTS.RECEIPTS.FONTS = { 'zh-CN': fontOf('zh-CN'), ja: fontOf('ja') };
        expect(pdfLanguageOf('zh-CN')).toBe('zh-CN');
        const chinese = (await extractText(await receiptPdf(receipt('zh-CN', { refunds: [{ amount: 300, date: '2026-03-10T10:00:00.000Z' }], refunded_total: 300 })), 'pdf')).text;
        expect(chinese).toContain('收据编号：R-2026-000123');
        expect(chinese).toContain('2026年3月4日');
        expect(chinese).toContain('专业版（月付）');
        expect(chinese).toContain('US$9.00');
        expect(chinese).toContain('visa 卡（尾号 4242）');
        expect(chinese).toContain('已于2026年3月10日退款 US$3.00');
        expect(chinese).toContain('Peña');

        const japanese = (await extractText(await receiptPdf(receipt('ja')), 'pdf')).text;
        expect(japanese).toContain(textsOf('receipts', 'ja')['pdf.title']);
        expect(japanese).toContain('2026年3月4日');
        expect(japanese).toContain('$9.00');
    });

    it('without a font it is in the default language, lines included, never with empty boxes, and the log says it once', async () => {
        config.PAYMENTS.RECEIPTS.FONTS = {};
        expect(pdfLanguageOf('zh-CN')).toBe('en');
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { text } = await extractText(await receiptPdf(receipt('zh-CN')), 'pdf');
        await receiptPdf(receipt('zh-CN'));
        await receiptPdf(receipt('en'));
        const said = warn.mock.calls.map(call => String(call[0])).filter(line => line.startsWith('Receipts:'));
        warn.mockRestore();
        expect(said).toEqual([expect.stringMatching(/a PDF in zh-CN was made in en: .*PAYMENTS\.RECEIPTS\.FONTS/)]);
        expect(text).toContain('Receipt');
        expect(text).toContain('March 4, 2026');
        expect(text).toContain('Pro (monthly)');
        expect(text).toContain('$9.00');
        expect(text).not.toContain('?');

        config.SERVER.DEFAULT_LANGUAGE = 'es';
        expect((await extractText(await receiptPdf(receipt('ja')), 'pdf')).text).toContain('Recibo');
        // A default language that needs a font and has none: English
        config.SERVER.DEFAULT_LANGUAGE = 'ja';
        expect(pdfLanguageOf('zh-CN')).toBe('en');
    });

    it('a font file that went away after the start counts as no font', () => {
        const file = path.join(folder, 'gone.ttf');
        fs.writeFileSync(file, testFont('A'));
        config.PAYMENTS.RECEIPTS.FONTS = { ja: file };
        fs.rmSync(file);
        expect(pdfLanguageOf('ja')).toBe('en');
    });

    it('a currency sign the built-in font does not have is written as its code', async () => {
        const { text } = await extractText(await receiptPdf(receipt('en', { currency: 'KRW', total: 5000 })), 'pdf');
        expect(text).toMatch(/KRW\s5,000/);
    });
});

describe('the configuration of the fonts', () => {
    it('refuses an unknown language, a file that is not there and one that is not a font, and says which', () => {
        const fake = path.join(folder, 'fake.ttf');
        fs.writeFileSync(fake, 'this is not a font');
        config.PAYMENTS.RECEIPTS.FONTS = { fr: 'x.ttf', 'zh-CN': path.join(folder, 'missing.ttf'), ja: fake, es: 'font.woff2' } as any;
        expect(receiptFontProblems(config)).toEqual([
            expect.stringContaining('PAYMENTS.RECEIPTS.FONTS has "fr"'),
            expect.stringMatching(/FONTS\.zh-CN.*does not exist or cannot be read/),
            expect.stringMatching(/FONTS\.ja.*is not a TrueType or OpenType font/),
            expect.stringMatching(/FONTS\.es.*is not a \.ttf or \.otf file/),
        ]);
        config.PAYMENTS.RECEIPTS.FONTS = { 'zh-CN': fontOf('zh-CN') };
        expect(receiptFontProblems(config)).toEqual([]);
    });

    it('the doctor says in one line which languages are on and have no font', () => {
        config.PAYMENTS.RECEIPTS.FONTS = {};
        config.PREFERENCES.LANGUAGES = ['en', 'es', 'pt-BR', 'zh-CN', 'ja'];
        expect(languagesWithoutFont(config)).toEqual(['zh-CN', 'ja']);
        expect(receiptFontWarnings(config)).toEqual([expect.stringMatching(/^the receipt PDF of people in zh-CN and ja comes in en: .*PAYMENTS\.RECEIPTS\.FONTS/)]);
        // Nobody reads Chinese or Japanese in this SaaS: nothing to say
        config.PREFERENCES.LANGUAGES = ['en', 'es'];
        expect(receiptFontWarnings(config)).toEqual([]);
    });
});
