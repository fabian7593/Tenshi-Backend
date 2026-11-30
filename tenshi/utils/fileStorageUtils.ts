import { getFileStorage } from "tenshi/services/FileStorage/FileStorageFactory";
import { StoredFile } from "tenshi/services/FileStorage/IFileStorage";

/*
    Helpers of the file storage (see tenshi/services/FileStorage): the storage of
    FILE_STORAGE.PROVIDER, "local" (default) or "s3".
*/

/**
 * Saves an uploaded file (multer, memory storage) with the key [filename].
 * @returns the saved file: its key, size, content type and public URL (public S3 files only)
 */
export async function uploadFile(file: Express.Multer.File, filename: string, isPublic: boolean): Promise<StoredFile> {
    return getFileStorage().save(filename, file.buffer, { contentType: file.mimetype, isPublic });
}

/**
 * A temporary address of a private file (S3 signed URL, FILE_STORAGE.AWS.MINUTES_LIMIT_PRIVATE_FILE),
 * or null when the storage serves the files through the app (local).
 */
export async function getFile(key: string): Promise<string | null> {
    return getFileStorage().getTemporaryUrl(key);
}
