import fs from 'fs';
import os from 'os';
import path from 'path';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { extractText } from '@TenshiJS/extraction/TextExtractor';
import { printable, receiptPdf } from '@TenshiJS/payments/ReceiptPdf';
import { receiptNumber, ReceiptView } from '@TenshiJS/payments/Receipts';

/*
    The PDF of a receipt: it is a real PDF whose text can be read back (number, seller, buyer, lines, totals), in English and
    Spanish, with ñ, accents and ¿ ¡ printed; a refund shows as a note; a logo that cannot be read is ignored.
*/

const view = (extra: Partial<ReceiptView> = {}): ReceiptView => ({
    id: 8, version: 1, number: 'R-2026-000123', issued_at: '2026-03-04T15:00:00.000Z', language: 'en', currency: 'USD',
    seller: { name: 'Acme Inc.', tax_id: '3-101-123456', address: ['Calle 1', 'San José, CR'], email: 'billing@acme.example' },
    buyer: { name: 'Compañía Peña ¿Sí?', tax_id: 'B-123', address: ['Avenida Ñandú 5', '28001 Madrid, ES'], email: 'cuentas@pena.example' },
    lines: [{ description: 'Pro (monthly)', quantity: 1, amount: 1000 }], discount: 100, credit_applied: 0, total: 900,
    payment: { id: 41, reference: 'PAY-7F3K9Q2M', provider: 'stripe', provider_payment_id: 'pi_1', method: { brand: 'visa', last4: '4242' } },
    refunds: [], refunded_total: 0, ...extra,
});

describe('receipt number and PDF', () => {
    const config = ConfigManager.getInstance().getConfig();
    const logoBefore = config.PAYMENTS.RECEIPTS.SELLER.LOGO_PATH;
    afterEach(() => { config.PAYMENTS.RECEIPTS.SELLER.LOGO_PATH = logoBefore; });

    it('the number is <PREFIX><YEAR>-<6 digits>', () => {
        expect(receiptNumber('R-', 2026, 123)).toBe('R-2026-000123');
        expect(receiptNumber('INV', 2027, 1)).toBe('INV2027-000001');
        expect(receiptNumber('', 2026, 1234567)).toBe('2026-1234567');
    });

    it('prints ñ, accents, ¿ and € and shows what it cannot print as ?', () => {
        expect(printable('Compañía ¿Qué? ¡Sí! 5 €')).toBe('Compañía ¿Qué? ¡Sí! 5 €');
        expect(printable('Привет 你好')).toBe('?????? ??');
    });

    it('is a PDF with the number, the seller, the buyer, the lines and the totals in English', async () => {
        const pdf = await receiptPdf(view());
        expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
        const { text, pages } = await extractText(pdf, 'pdf');
        expect(pages).toBe(1);
        expect(text).toContain('Receipt');
        expect(text).toContain('R-2026-000123');
        expect(text).toContain('Acme Inc.');
        expect(text).toContain('Compañía Peña ¿Sí?');
        expect(text).toContain('Avenida Ñandú 5');
        expect(text).toContain('Pro (monthly)');
        expect(text).toContain('10.00 USD');
        expect(text).toContain('9.00 USD');
        expect(text).toContain('card ending 4242');
        expect(text).toContain('March 4, 2026');
    });

    it('is in Spanish for a receipt issued in Spanish, with the refunds as notes', async () => {
        const pdf = await receiptPdf(view({ language: 'es', refunds: [{ amount: 300, date: '2026-03-10T10:00:00.000Z' }], refunded_total: 300 }));
        const { text } = await extractText(pdf, 'pdf');
        expect(text).toContain('Recibo');
        expect(text).toContain('FACTURADO A');
        expect(text).toContain('Número de recibo');
        expect(text).toContain('tarjeta terminada en 4242');
        expect(text).toContain('4 de marzo de 2026');
        expect(text).toMatch(/Reembolso de 3\.00 USD el 10 de marzo de 2026/);
        expect(text).toContain('Compañía Peña ¿Sí?');
    });

    it('ignores a logo that is not a PNG or JPEG or cannot be read, and draws a real one', async () => {
        config.PAYMENTS.RECEIPTS.SELLER.LOGO_PATH = path.join(os.tmpdir(), 'tenshi-no-such-logo.png');
        expect((await receiptPdf(view())).subarray(0, 5).toString()).toBe('%PDF-');

        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-logo-'));
        try {
            const notImage = path.join(folder, 'logo.png');
            fs.writeFileSync(notImage, 'this is not an image');
            config.PAYMENTS.RECEIPTS.SELLER.LOGO_PATH = notImage;
            const withoutLogo = await receiptPdf(view());
            expect((await extractText(withoutLogo, 'pdf')).text).toContain('R-2026-000123');

            const png = path.join(folder, 'real.png');
            // A 1x1 PNG
            fs.writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
            config.PAYMENTS.RECEIPTS.SELLER.LOGO_PATH = png;
            const withLogo = await receiptPdf(view());
            expect(withLogo.length).toBeGreaterThan(withoutLogo.length);
            expect((await extractText(withLogo, 'pdf')).text).toContain('R-2026-000123');
        } finally {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    });
});
