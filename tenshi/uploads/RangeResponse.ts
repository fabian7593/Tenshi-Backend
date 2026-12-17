import type { Request, Response } from "express";
import { ByteRange, IFileStorage } from "tenshi/services/FileStorage/IFileStorage";

/*
    Downloads of big files with the HTTP header Range (RFC 7233), the same for the local folder and S3:

        Range: bytes=0-1023     the first 1024 bytes      -> 206 Partial Content, Content-Range: bytes 0-1023/5000
        Range: bytes=1000-      from byte 1000 to the end -> 206
        Range: bytes=-500       the last 500 bytes        -> 206
        Range: bytes=9000-      beyond the end            -> 416 Range Not Satisfiable, Content-Range: bytes * /5000
        no Range, or one we ignore                         -> 200 with the whole file

    A header that is not a single "bytes" range (several ranges, another unit, a bad syntax) is ignored,
    as the RFC allows: the client gets the whole file. A player or a download manager can then
    continue an interrupted download from where it stopped.
*/

/** What to do with a Range header, once the size of the file is known. */
export type RangeDecision =
    | { kind: "whole" }
    | { kind: "partial"; range: ByteRange }
    | { kind: "unsatisfiable" };

/** Reads a Range header for a file of [size] bytes. */
export function decideRange(header: string | undefined, size: number): RangeDecision {
    if (header === undefined || header === "") return { kind: "whole" };
    const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
    // Another unit, several ranges ("0-1,5-9") or a bad syntax: ignored
    if (match === null || (match[1] === "" && match[2] === "")) return { kind: "whole" };

    if (match[1] === "") {
        // The last N bytes
        const last = Number(match[2]);
        if (last === 0 || size === 0) return { kind: "unsatisfiable" };
        return { kind: "partial", range: { start: Math.max(0, size - last), end: size - 1 } };
    }

    const start = Number(match[1]);
    const requestedEnd = match[2] === "" ? size - 1 : Number(match[2]);
    // The last byte before the first one is an invalid range: ignored
    if (match[2] !== "" && requestedEnd < start) return { kind: "whole" };
    if (start >= size) return { kind: "unsatisfiable" };
    return { kind: "partial", range: { start, end: Math.min(requestedEnd, size - 1) } };
}

/** How a file is sent to the client. */
export interface SendFileOptions {
    storage: IFileStorage;
    key: string;
    /** The name the browser proposes when it saves the file */
    downloadName: string;
    /** The type to send when the storage cannot know it (a key without an extension); default: what the storage says */
    contentType?: string;
}

/** The characters of a file name that are safe inside a header. */
function headerSafeName(name: string): string {
    return name.replace(/[^A-Za-z0-9._-]+/g, "_") || "file";
}

/** The header that saves a file as [name]: a plain name for every client, and the real one, with its accents (RFC 6266). */
export function attachmentHeader(name: string): string {
    const plain = headerSafeName(name);
    const real = encodeURIComponent(name.replace(/[\u0000-\u001f\u007f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "")).replace(/['()*]/g, sign => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`);
    return plain === name ? `attachment; filename="${plain}"` : `attachment; filename="${plain}"; filename*=UTF-8''${real}`;
}

/**
 * Sends a file of the storage honouring Range (and HEAD). Returns false when the file does not
 * exist (nothing was sent: the caller answers its 404).
 */
export async function sendStoredFile(req: Request, res: Response, options: SendFileOptions): Promise<boolean> {
    const info = await options.storage.stat(options.key);
    if (info === null) return false;

    const decision = decideRange(req.headers.range, info.size);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Type", options.contentType ?? info.contentType);
    res.setHeader("Content-Disposition", attachmentHeader(options.downloadName));
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");

    if (decision.kind === "unsatisfiable") {
        res.setHeader("Content-Range", `bytes */${info.size}`);
        res.status(416).end();
        return true;
    }

    const range = decision.kind === "partial" ? decision.range : undefined;
    if (range) {
        res.status(206);
        res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${info.size}`);
        res.setHeader("Content-Length", String(range.end - range.start + 1));
    } else {
        res.setHeader("Content-Length", String(info.size));
    }

    if (req.method === "HEAD") {
        res.end();
        return true;
    }

    const file = await options.storage.read(options.key, range);
    if (file === null) {
        // Deleted between the two calls
        res.removeHeader("Content-Range");
        res.removeHeader("Content-Length");
        res.status(404);
        return false;
    }
    file.stream.on("error", () => res.destroy());
    // The client left: stop reading the file
    res.on("close", () => file.stream.destroy());
    file.stream.pipe(res);
    return true;
}
