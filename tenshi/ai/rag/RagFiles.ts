import type { Request, Response } from "express";
import type { RagDocument } from "tenshi/entity/RagDocument";
import { TextExtraction } from "tenshi/entity/TextExtraction";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { getFileStorage } from "tenshi/services/FileStorage/FileStorageFactory";
import { OwnedTaskRepository } from "tenshi/uploads/OwnedTaskRepository";
import { attachmentHeader, sendStoredFile } from "tenshi/uploads/RangeResponse";

/*
    3.1.27: the file behind a source, or behind an attachment of a conversation.

        textViewOf(document)     what the AI reads of it, to read it on the screen
        sendFileOf(req, res, d)  the file itself: the original PDF or Word file (the upload its text came from), or the text

    Who may ask is decided before: every reader of a source reads its text; downloading a source of a company needs
    rag.download (RagAccess.ts); an attachment belongs to the owner of its conversation.
*/

/** The most characters one view answers: a longer file is read complete by downloading it. */
export const RAG_VIEW_MAX_CHARS = 100_000;

export type RagFileKind = "pdf" | "docx" | "text";

export interface RagTextView {
    kind: RagFileKind;
    text: string;
    /** Whether the text is only its first RAG_VIEW_MAX_CHARS characters */
    cut: boolean;
}

/** The extraction the text of [document] came from, of the organization of the request (null: it was written as a text). */
async function extractionOf(document: RagDocument): Promise<TextExtraction | null> {
    if (document.extraction_id === null || !isModuleActive("uploads")) return null;
    return new OwnedTaskRepository<TextExtraction>(TextExtraction).findVisible(document.extraction_id, null);
}

/** What the AI reads of [document], at most RAG_VIEW_MAX_CHARS characters. */
export async function textViewOf(document: RagDocument): Promise<RagTextView> {
    const kind = (await extractionOf(document))?.kind;
    return {
        kind: kind === "pdf" || kind === "docx" ? kind : "text",
        text: document.content.slice(0, RAG_VIEW_MAX_CHARS),
        cut: document.content.length > RAG_VIEW_MAX_CHARS,
    };
}

/** The name a text is saved with: its own, with ".txt" unless it is already the name of a text file. */
function textNameOf(source: string): string {
    return /\.(txt|md|csv|json)$/i.test(source) ? source : `${source}.txt`;
}

/**
 * Sends the file of [document]: the original one while it is in the storage, or its text (a text file, or an original that
 * was deleted with the account of who uploaded it).
 */
export async function sendFileOf(req: Request, res: Response, document: RagDocument): Promise<void> {
    const extraction = await extractionOf(document);
    if (extraction !== null && await sendStoredFile(req, res, {
        storage: getFileStorage(), key: extraction.source_key, downloadName: document.source,
    })) return;
    res.status(200);
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Content-Disposition", attachmentHeader(textNameOf(document.source)));
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.end(document.content);
}
