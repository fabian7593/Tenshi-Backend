/*
    The text of a PDF or a DOCX, for the RAG. The two readers are optional packages, so the
    rest of Tenshi works without them:

        PDF   unpdf     (MIT)       the pdf.js of Mozilla, packaged for servers, with no native code
        DOCX  mammoth   (BSD-2)     reads word/document.xml of the zip

    Without its package the extraction ends with an ExtractionError "LIBRARY_MISSING" that says which
    one to install.
*/

export type ExtractKind = "pdf" | "docx";

export class ExtractionError extends Error {
    constructor(readonly code: "UNSUPPORTED" | "LIBRARY_MISSING" | "TOO_LARGE" | "UNREADABLE", message: string) {
        super(message);
        this.name = "ExtractionError";
    }
}

/** The kind of a file by its name (the extension), or null when it is neither. */
export function extractKindOf(fileName: string): ExtractKind | null {
    const extension = String(fileName).split(".").pop()?.toLowerCase();
    return extension === "pdf" || extension === "docx" ? extension : null;
}

function loadLibrary(name: string): any {
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        return require(name);
    } catch {
        throw new ExtractionError("LIBRARY_MISSING", `Reading this file needs the optional package ${name} (npm install ${name})`);
    }
}

/** The text of [content] and its pages (0 for a DOCX, which has no fixed pages). */
export async function extractText(content: Buffer, kind: ExtractKind): Promise<{ text: string; pages: number }> {
    if (kind === "pdf") {
        const pdf = loadLibrary("unpdf");
        try {
            // No warnings in the log, and no eval of fonts: a PDF is a file of a stranger
            const document = await pdf.getDocumentProxy(new Uint8Array(content), { verbosity: 0, isEvalSupported: false });
            const result = await pdf.extractText(document, { mergePages: true });
            return { text: String(result.text), pages: Number(result.totalPages) };
        } catch {
            throw new ExtractionError("UNREADABLE", "The PDF could not be read (damaged or protected with a password)");
        }
    }
    const mammoth = loadLibrary("mammoth");
    try {
        const result = await mammoth.extractRawText({ buffer: content });
        return { text: String(result.value), pages: 0 };
    } catch {
        throw new ExtractionError("UNREADABLE", "The DOCX could not be read (damaged, or not a Word file)");
    }
}
