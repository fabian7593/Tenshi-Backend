import fs from "fs";
import path from "path";
import { APP_ROOT } from "tenshi/config/ConfigManager";
import { ByteRange, FileDownload, FileInfo, IFileStorage, SaveFileOptions, StoredFile, assertSafeKey, contentTypeOf } from "tenshi/services/FileStorage/IFileStorage";

/**
 * The project folder: APP_ROOT when running the sources, its parent when running the build
 * (so the sources and the build use the same files).
 */
export function projectRoot(): string {
    return path.basename(APP_ROOT) === "build" ? path.resolve(APP_ROOT, "..") : APP_ROOT;
}

/** The storage folder of FILE_STORAGE.LOCAL.PATH: absolute, or relative to the project folder. */
export function resolveStorageRoot(configuredPath: string): string {
    const value = String(configuredPath ?? "").trim() || "storage/files";
    return path.isAbsolute(value) ? path.normalize(value) : path.resolve(projectRoot(), value);
}

/** Errors of a rename that Windows raises for a moment while an antivirus or the indexer holds the new file. */
const TRANSIENT_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * fs.rename that tries again a few times when the system says the file is busy for a moment (Windows keeps a
 * freshly written file locked while it is scanned). Any other error, or the last try, is thrown as it is.
 */
export async function renameWithRetry(from: string, to: string, rename: (from: string, to: string) => Promise<void> = fs.promises.rename, tries: number = 5): Promise<void> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await rename(from, to);
        } catch (error: any) {
            if (attempt >= tries || !TRANSIENT_RENAME_CODES.has(error?.code)) throw error;
            await new Promise(resolve => setTimeout(resolve, 20 * attempt));
        }
    }
}

/**
 * Files in a folder of this server. The folder is never served as static content: the files are
 * streamed by the routes that check the JWT and the role (see DocumentController.download).
 */
export class LocalDiskStorage implements IFileStorage {
    readonly provider = "local" as const;
    private readonly root: string;

    constructor(root: string) {
        this.root = path.resolve(root);
    }

    getRoot(): string {
        return this.root;
    }

    /** The absolute path of a key, always inside the root folder. */
    private pathOf(key: string): string {
        const fullPath = path.resolve(this.root, assertSafeKey(key));
        if (fullPath !== this.root && !fullPath.startsWith(this.root + path.sep)) {
            throw new Error("Invalid file key");
        }
        return fullPath;
    }

    async save(key: string, content: Buffer, options: SaveFileOptions = {}): Promise<StoredFile> {
        const fullPath = this.pathOf(key);
        await fs.promises.mkdir(path.dirname(fullPath), { recursive: true });
        // Written next to the target and renamed: a reader never sees half a file
        const temporary = `${fullPath}.${process.pid}.${Date.now()}.tmp`;
        await fs.promises.writeFile(temporary, content);
        await renameWithRetry(temporary, fullPath);
        return { key, size: content.length, contentType: options.contentType || contentTypeOf(key), publicUrl: null };
    }

    async read(key: string, range?: ByteRange): Promise<FileDownload | null> {
        const fullPath = this.pathOf(key);
        try {
            const stat = await fs.promises.stat(fullPath);
            if (!stat.isFile()) return null;
            if (range) {
                return { stream: fs.createReadStream(fullPath, { start: range.start, end: range.end }), contentType: contentTypeOf(key), size: range.end - range.start + 1 };
            }
            return { stream: fs.createReadStream(fullPath), contentType: contentTypeOf(key), size: stat.size };
        } catch (error: any) {
            if (error?.code === "ENOENT") return null;
            throw error;
        }
    }

    async stat(key: string): Promise<FileInfo | null> {
        try {
            const stat = await fs.promises.stat(this.pathOf(key));
            return stat.isFile() ? { size: stat.size, contentType: contentTypeOf(key) } : null;
        } catch (error: any) {
            if (error?.code === "ENOENT") return null;
            throw error;
        }
    }

    async exists(key: string): Promise<boolean> {
        try {
            return (await fs.promises.stat(this.pathOf(key))).isFile();
        } catch {
            return false;
        }
    }

    async delete(key: string): Promise<boolean> {
        try {
            await fs.promises.unlink(this.pathOf(key));
            return true;
        } catch (error: any) {
            if (error?.code === "ENOENT") return false;
            throw error;
        }
    }

    async getTemporaryUrl(): Promise<string | null> {
        return null;
    }
}
