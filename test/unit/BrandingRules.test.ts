import {
    ACCENT_MIN_CONTRAST, BRANDING_BACKGROUNDS, accentContrast, contrastRatio, normalizeHexColor, parseHexColor, relativeLuminance,
} from '@TenshiJS/tenancy/BrandingContrast';
import { RESERVED_SLUGS, SLUG_MAX, checkSlug, slugify, stableSlugFor } from '@TenshiJS/tenancy/OrgSlug';
import { imageInfoOf } from '@TenshiJS/tenancy/ImageInfo';
import { parseBrandingChange, parseLogoUpload, slugOfQuery } from '@TenshiJS/builtin/organization/validations/OrganizationBrandingValidations';
import { appliedBranding, logoUrlOf } from '@TenshiJS/builtin/organization/services/OrganizationBranding';
import { Organization } from '@TenshiJS/entity/Organization';

/*
    unit: the pure rules of the branding of a company (2.1l.1): the WCAG contrast of the accent, the slug, the reading of the image of a logo,
    the bodies of the routes and what applies at each level. No database.
*/

describe('contrast of the accent (WCAG 2.x)', () => {
    it('gives the known ratios: black on white is 21, equal colors are 1', () => {
        const black = { r: 0, g: 0, b: 0 };
        const white = { r: 255, g: 255, b: 255 };
        expect(contrastRatio(black, white)).toBeCloseTo(21, 5);
        expect(contrastRatio(white, white)).toBeCloseTo(1, 5);
        expect(relativeLuminance(white)).toBeCloseTo(1, 5);
        expect(relativeLuminance(black)).toBe(0);
        // #767676 is the classic "just AA" gray on white: 4.54
        expect(contrastRatio(parseHexColor('#767676')!, white)).toBeCloseTo(4.54, 2);
    });

    it('reads #rgb and #rrggbb, in any case, and writes #rrggbb in lower case', () => {
        expect(parseHexColor('#0369A1')).toEqual({ r: 3, g: 105, b: 161 });
        expect(normalizeHexColor('#ABC')).toBe('#aabbcc');
        expect(normalizeHexColor(' #0369a1 ')).toBe('#0369a1');
        for (const bad of ['0369a1', '#12', '#12345', '#gggggg', 'red', '', null, 12, '#0369a1ff']) expect(normalizeHexColor(bad)).toBeNull();
    });

    it('a mid blue passes on both themes and a pale or a near-black color fails on one, with the reason', () => {
        const blue = accentContrast('#0369a1');
        expect(blue.ok).toBe(true);
        expect(blue.themes.map(item => item.theme)).toEqual(['light', 'dark']);
        expect(blue.themes.every(item => item.ratio >= ACCENT_MIN_CONTRAST && item.reason === null)).toBe(true);

        const pale = accentContrast('#ffe066');
        expect(pale.ok).toBe(false);
        expect(pale.themes.find(item => item.theme === 'light')).toEqual(expect.objectContaining({ ok: false, reason: 'too_light', required: 3, background: BRANDING_BACKGROUNDS.light }));
        expect(pale.themes.find(item => item.theme === 'dark')?.ok).toBe(true);

        const dark = accentContrast('#0a0a14');
        expect(dark.ok).toBe(false);
        expect(dark.themes.find(item => item.theme === 'dark')).toEqual(expect.objectContaining({ ok: false, reason: 'too_dark' }));
        expect(dark.themes.find(item => item.theme === 'light')?.ok).toBe(true);
    });

    it('the text on the accent is black or white, whichever has the higher ratio, and it always reaches AA for some of them', () => {
        expect(accentContrast('#ffe066').on_accent.color).toBe('#000000');
        expect(accentContrast('#0a0a14').on_accent.color).toBe('#ffffff');
        // The worst case of all colors is a medium gray: still above 4.5
        for (const gray of ['#757575', '#777777', '#767676', '#808080']) expect(accentContrast(gray).on_accent.ok).toBe(true);
        expect(() => accentContrast('nope')).toThrow();
    });
});

describe('slug of a company', () => {
    it('accepts 3 to 40 characters of lower case letters, digits and single hyphens', () => {
        for (const good of ['acme', 'acme-co', 'a1b', 'x'.repeat(SLUG_MAX), 'a-b-c', '123']) expect(checkSlug(good)).toEqual({ ok: true, slug: good });
        expect(checkSlug('  acme  ')).toEqual({ ok: true, slug: 'acme' });
    });

    it('refuses what is not a slug, with the code of the problem', () => {
        expect(checkSlug('')).toEqual({ ok: false, problem: 'required' });
        expect(checkSlug(undefined)).toEqual({ ok: false, problem: 'required' });
        expect(checkSlug('ab')).toEqual({ ok: false, problem: 'too_short' });
        expect(checkSlug('x'.repeat(SLUG_MAX + 1))).toEqual({ ok: false, problem: 'too_long' });
        for (const bad of ['Acme', 'ac me', '-acme', 'acme-', 'ac--me', 'ac_me', 'acmé', 'ac.me', 'ac/me']) expect(checkSlug(bad)).toEqual({ ok: false, problem: 'format' });
        for (const word of ['admin', 'api', 'sign-in', 'login', 'www', 'tenshi']) {
            expect(RESERVED_SLUGS.has(word)).toBe(true);
            expect(checkSlug(word)).toEqual({ ok: false, problem: 'reserved' });
        }
    });

    it('makes a slug from a name: no accents, hyphens between words, cut at the limit', () => {
        expect(slugify('Panadería  El Sol, S.A.')).toBe('panaderia-el-sol-s-a');
        expect(slugify('  --Acme!!  ')).toBe('acme');
        expect(slugify('日本語')).toBe('');
        expect(slugify('a'.repeat(60))).toBe('a'.repeat(SLUG_MAX));
        expect(slugify(`${'a'.repeat(39)} b`).endsWith('-')).toBe(false);
    });

    it('gives the same slug every time, never a taken or a reserved one, and always a valid one', () => {
        const id = '0e6c1f0a-5b1d-4c0e-8f2a-9b3d4c5e6f70';
        expect(stableSlugFor('Acme Inc', id, new Set())).toBe('acme-inc');
        expect(stableSlugFor('Acme Inc', id, new Set())).toBe('acme-inc');
        // taken: the first characters of the id make it unique
        expect(stableSlugFor('Acme Inc', id, new Set(['acme-inc']))).toBe('acme-inc-0e6c1f');
        // reserved, too short or empty names still give a valid slug
        for (const name of ['Admin', 'ab', '', '日本語', '!!!']) {
            const slug = stableSlugFor(name, id, new Set());
            expect(checkSlug(slug)).toEqual({ ok: true, slug });
        }
        // even when every candidate is taken, the last one is the whole id, which no other company has
        const taken = new Set(['acme-inc', 'acme-inc-0e6c1f', 'acme-inc-0e6c1f0a5b1d', `acme-inc-${id.replace(/-/g, '').slice(0, 32)}`.slice(0, SLUG_MAX)]);
        const last = stableSlugFor('Acme Inc', id, taken);
        expect(taken.has(last)).toBe(false);
        expect(checkSlug(last).ok).toBe(true);
        // a long name keeps room for the suffix
        const longTaken = new Set([slugify('x'.repeat(80))]);
        const long = stableSlugFor('x'.repeat(80), id, longTaken);
        expect(long.length).toBeLessThanOrEqual(SLUG_MAX);
        expect(long.endsWith('0e6c1f')).toBe(true);
    });
});

describe('the image of a logo', () => {
    const png = (width: number, height: number): Buffer => {
        const bytes = Buffer.alloc(33);
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
        bytes.writeUInt32BE(13, 8);
        bytes.write('IHDR', 12, 'latin1');
        bytes.writeUInt32BE(width, 16);
        bytes.writeUInt32BE(height, 20);
        return bytes;
    };
    const jpeg = (width: number, height: number): Buffer => {
        // SOI, an APP0 segment of 16 bytes, then SOF0 with the size
        const app0 = Buffer.concat([Buffer.from([0xff, 0xe0, 0x00, 0x10]), Buffer.alloc(14)]);
        const sof = Buffer.alloc(19);
        sof.set([0xff, 0xc0, 0x00, 0x11, 0x08], 0);
        sof.writeUInt16BE(height, 5);
        sof.writeUInt16BE(width, 7);
        return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof]);
    };
    const webpLossy = (width: number, height: number): Buffer => {
        const bytes = Buffer.alloc(40);
        bytes.write('RIFF', 0, 'latin1'); bytes.write('WEBP', 8, 'latin1'); bytes.write('VP8 ', 12, 'latin1');
        bytes.set([0x9d, 0x01, 0x2a], 23);
        bytes.writeUInt16LE(width, 26); bytes.writeUInt16LE(height, 28);
        return bytes;
    };
    const webpLossless = (width: number, height: number): Buffer => {
        const bytes = Buffer.alloc(40);
        bytes.write('RIFF', 0, 'latin1'); bytes.write('WEBP', 8, 'latin1'); bytes.write('VP8L', 12, 'latin1');
        bytes[20] = 0x2f;
        bytes.writeUInt32LE(((width - 1) | ((height - 1) << 14)) >>> 0, 21);
        return bytes;
    };
    const webpExtended = (width: number, height: number): Buffer => {
        const bytes = Buffer.alloc(40);
        bytes.write('RIFF', 0, 'latin1'); bytes.write('WEBP', 8, 'latin1'); bytes.write('VP8X', 12, 'latin1');
        bytes.writeUIntLE(width - 1, 24, 3); bytes.writeUIntLE(height - 1, 27, 3);
        return bytes;
    };

    it('reads the type and the size of a PNG, a JPEG and the three kinds of WebP from the bytes', () => {
        expect(imageInfoOf(png(256, 128))).toEqual({ type: 'png', width: 256, height: 128 });
        expect(imageInfoOf(jpeg(640, 480))).toEqual({ type: 'jpeg', width: 640, height: 480 });
        expect(imageInfoOf(webpLossy(300, 200))).toEqual({ type: 'webp', width: 300, height: 200 });
        expect(imageInfoOf(webpLossless(1000, 500))).toEqual({ type: 'webp', width: 1000, height: 500 });
        expect(imageInfoOf(webpExtended(2048, 64))).toEqual({ type: 'webp', width: 2048, height: 64 });
    });

    it('refuses everything else: an SVG, a GIF, text, an empty file and a broken header', () => {
        expect(imageInfoOf(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"></svg>'))).toBeNull();
        expect(imageInfoOf(Buffer.from('GIF89a\x10\x00\x10\x00', 'latin1'))).toBeNull();
        expect(imageInfoOf(Buffer.from('hello world, this is not an image at all'))).toBeNull();
        expect(imageInfoOf(Buffer.alloc(0))).toBeNull();
        expect(imageInfoOf(png(0, 10))).toBeNull();
        expect(imageInfoOf(png(100, 100).subarray(0, 20))).toBeNull();
        expect(imageInfoOf(Buffer.from([0xff, 0xd8, 0xff]))).toBeNull();
    });
});

describe('the bodies of the branding routes', () => {
    const errorsOf = (run: () => unknown) => {
        try { run(); } catch (error) { return (error as { fieldErrors?: unknown[] }).fieldErrors; }
        throw new Error('it did not throw');
    };

    it('PUT: reads each field, keeps the ones that are not sent as undefined and null clears', () => {
        expect(parseBrandingChange({ display_name: '  Acme  ', accent_color: '#ABC', hide_powered_by: true, slug: 'acme-co' }))
            .toEqual({ displayName: 'Acme', accentColor: '#aabbcc', hidePoweredBy: true, slug: 'acme-co' });
        expect(parseBrandingChange({ display_name: null })).toEqual({ displayName: null });
        expect(parseBrandingChange({ accent_color: null })).toEqual({ accentColor: null });
        expect(parseBrandingChange({ hide_powered_by: false })).toEqual({ hidePoweredBy: false });
    });

    it('PUT: stable codes per field', () => {
        expect(errorsOf(() => parseBrandingChange({}))).toEqual([{ field: 'display_name', code: 'required' }]);
        expect(errorsOf(() => parseBrandingChange({ display_name: '  ' }))).toEqual([{ field: 'display_name', code: 'invalid' }]);
        expect(errorsOf(() => parseBrandingChange({ display_name: 'x'.repeat(151) }))).toEqual([{ field: 'display_name', code: 'too_long', params: { max: 150 } }]);
        expect(errorsOf(() => parseBrandingChange({ accent_color: 'blue' }))).toEqual([{ field: 'accent_color', code: 'format' }]);
        expect(errorsOf(() => parseBrandingChange({ hide_powered_by: 'yes' }))).toEqual([{ field: 'hide_powered_by', code: 'invalid' }]);
        expect(errorsOf(() => parseBrandingChange({ slug: 'ab' }))).toEqual([{ field: 'slug', code: 'too_short', params: { min: 3 } }]);
        expect(errorsOf(() => parseBrandingChange({ slug: 'Acme' }))).toEqual([{ field: 'slug', code: 'format' }]);
        expect(errorsOf(() => parseBrandingChange({ slug: 'admin' }))).toEqual([{ field: 'slug', code: 'invalid', params: { reason: 'reserved' } }]);
    });

    it('POST logo: the tus id', () => {
        expect(parseLogoUpload({ upload_id: ' b93ce671e04da111488270d2bf320384 ' })).toBe('b93ce671e04da111488270d2bf320384');
        expect(errorsOf(() => parseLogoUpload({}))).toEqual([{ field: 'upload_id', code: 'required' }]);
        expect(errorsOf(() => parseLogoUpload({ upload_id: '../x' }))).toEqual([{ field: 'upload_id', code: 'format' }]);
    });

    it('the public read: a slug that cannot be one is the same as a missing one (null)', () => {
        expect(slugOfQuery('Acme-Co')).toBe('acme-co');
        for (const bad of [undefined, '', 'ab', 'admin', 'a b', ['acme'], 12]) expect(slugOfQuery(bad)).toBeNull();
    });
});

describe('what applies at each level', () => {
    const row = Object.assign(new Organization(), {
        id: 'o1', name: 'Acme Inc', display_name: 'Acme', accent_color: '#0369a1', hide_powered_by: true,
        logo_storage_key: 'organization-logos/3f9a1c5e7b2d4a6c8e0f1a2b.png',
    });

    it('none applies nothing, basic applies the name, the logo and the color, white_label also hides the brand', () => {
        expect(appliedBranding(row, 'none')).toBeNull();
        expect(appliedBranding(row, 'basic')).toEqual({
            display_name: 'Acme', logo_url: '/organization/branding/logo_file/3f9a1c5e7b2d4a6c8e0f1a2b.png', accent_color: '#0369a1', hide_powered_by: false,
        });
        expect(appliedBranding(row, 'white_label')?.hide_powered_by).toBe(true);
    });

    it('without a display name it shows the name, and without a logo there is no address', () => {
        const plain = Object.assign(new Organization(), { id: 'o2', name: 'Plain Co', display_name: null, accent_color: null, hide_powered_by: false, logo_storage_key: null });
        expect(appliedBranding(plain, 'basic')).toEqual({ display_name: 'Plain Co', logo_url: null, accent_color: null, hide_powered_by: false });
        expect(logoUrlOf(plain)).toBeNull();
    });
});
