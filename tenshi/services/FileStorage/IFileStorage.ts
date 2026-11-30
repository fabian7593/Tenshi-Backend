import { Readable } from "stream";

/** Options of a file that is saved. */
export interface SaveFileOptions {
    /** MIME type ("image/png"); guessed from the extension when missing */
    contentType?: string | null;
    /** Public file (S3: under FILE_STORAGE.AWS.PUBLIC_FOLDER, readable without signature) */
    isPublic?: boolean;
}

/** A saved file. */
export interface StoredFile {
    /** The key to read or delete it later (keep it in the database) */
    key: string;
    size: number;
    contentType: string;
    /** Address anybody can open (public S3 files only), null otherwise */
    publicUrl: string | null;
}

/** Some bytes of a file, both ends included (the ends of an HTTP "Range: bytes=start-end"). */
export interface ByteRange {
    start: number;
    end: number;
}

/** What a storage knows about a file without reading it. */
export interface FileInfo {
    /** Bytes of the whole file */
    size: number;
    contentType: string;
}

/** A file being read. */
export interface FileDownload {
    stream: Readable;
    contentType: string;
    /** Bytes of this stream (the range, when one was asked), when the storage knows them */
    size: number | null;
}

/**
 * Where the application keeps uploaded files.
 *
 *  - LocalDiskStorage (default): a folder of this server (FILE_STORAGE.LOCAL.PATH), outside any public
 *    folder; files are only served through routes that check the JWT and the role.
 *  - S3Storage: AWS S3 or a compatible service (FILE_STORAGE.AWS, with ENDPOINT for MinIO, R2...).
 *
 * Keys are relative paths made of letters, digits, ".", "_", "-" and "/" (never ".." or a leading "/").
 */
export interface IFileStorage {
    readonly provider: "local" | "s3";
    save(key: string, content: Buffer, options?: SaveFileOptions): Promise<StoredFile>;
    /** null when the file does not exist. With [range] only those bytes are read (the range must lie inside the file: see stat) */
    read(key: string, range?: ByteRange): Promise<FileDownload | null>;
    /** The size and type of a file, or null when it does not exist */
    stat(key: string): Promise<FileInfo | null>;
    exists(key: string): Promise<boolean>;
    /** true when something was deleted */
    delete(key: string): Promise<boolean>;
    /**
     * An address the client can open for a while without the app (S3 signed URL), or null when the
     * storage cannot do it (local files are streamed by the app).
     */
    getTemporaryUrl(key: string, minutes?: number): Promise<string | null>;
}

const SAFE_KEY = /^[A-Za-z0-9_][A-Za-z0-9._-]*(\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/;

/** Throws when [key] could leave the storage folder or is not a plain relative path. */
export function assertSafeKey(key: string): string {
    if (typeof key !== "string" || key.length === 0 || key.length > 512 || !SAFE_KEY.test(key) ||
        key.split("/").some(part => part === "." || part === "..")) {
        throw new Error("Invalid file key");
    }
    return key;
}

/** A file name made safe for a key: anything but letters, digits, ".", "_" and "-" becomes "_". */
export function safeFileName(name: string): string {
    const cleaned = String(name ?? "").normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._-]+/, "");
    return (cleaned === "" ? "file" : cleaned).slice(0, 200);
}

const MIME_TYPES: Record<string, string> = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
    pdf: "application/pdf", txt: "text/plain", csv: "text/csv", json: "application/json",
    doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    zip: "application/zip", mp4: "video/mp4", mp3: "audio/mpeg",
};

/** The MIME type of a key by its extension (application/octet-stream when unknown). */
export function contentTypeOf(key: string): string {
    const extension = String(key).split(".").pop()?.toLowerCase() ?? "";
    return MIME_TYPES[extension] ?? "application/octet-stream";
}
