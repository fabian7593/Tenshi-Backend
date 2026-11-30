import { ExtractionError, extractKindOf, extractText } from '@TenshiJS/extraction/TextExtractor';
import { makeDocx, makePdf } from '../support/fileFixtures';

/*
    The text of PDF and DOCX files. The files are built here, a few bytes long (nothing is downloaded);
    the libraries are the optional packages unpdf and mammoth.
*/

describe('extractKindOf', () => {
    it('knows a PDF and a DOCX by the extension, in any letter case', () => {
        expect(extractKindOf('Report.PDF')).toBe('pdf');
        expect(extractKindOf('notes.final.docx')).toBe('docx');
        expect(extractKindOf('table.xlsx')).toBeNull();
        expect(extractKindOf('noextension')).toBeNull();
    });
});

describe('extractText', () => {
    it('reads the text and the pages of a PDF', async () => {
        const result = await extractText(makePdf('Hello Tenshi uploads'), 'pdf');
        expect(result.text).toContain('Hello Tenshi uploads');
        expect(result.pages).toBe(1);
    });

    it('reads the paragraphs of a DOCX', async () => {
        const result = await extractText(makeDocx(['First paragraph', 'Second paragraph']), 'docx');
        expect(result.text).toContain('First paragraph');
        expect(result.text).toContain('Second paragraph');
        expect(result.pages).toBe(0);
    });

    it('says a damaged PDF or DOCX cannot be read', async () => {
        await expect(extractText(Buffer.from('this is not a pdf'), 'pdf')).rejects.toMatchObject({ code: 'UNREADABLE' });
        await expect(extractText(Buffer.from('this is not a zip'), 'docx')).rejects.toMatchObject({ code: 'UNREADABLE' });
    });

    it.each([['pdf', 'unpdf'], ['docx', 'mammoth']] as const)('says which package to install when the one of %s is missing', async (kind, library) => {
        await jest.isolateModulesAsync(async () => {
            jest.doMock(library, () => { throw new Error('Cannot find module'); });
            const fresh = require('@TenshiJS/extraction/TextExtractor');
            const failure = await fresh.extractText(Buffer.from('x'), kind).catch((error: unknown) => error);
            expect(failure).toBeInstanceOf(fresh.ExtractionError);
            expect(failure).toMatchObject({ code: 'LIBRARY_MISSING' });
            expect(String((failure as Error).message)).toContain(`npm install ${library}`);
        });
        jest.dontMock(library);
        expect(ExtractionError.name).toBe('ExtractionError');
    });
});
