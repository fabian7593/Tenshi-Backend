/*
    Factory of file storage: local disk or S3 by configuration, or the one the application set.
*/
import ConfigManager from "tenshi/config/ConfigManager";
import { IFileStorage } from "tenshi/services/FileStorage/IFileStorage";
import { LocalDiskStorage, resolveStorageRoot } from "tenshi/services/FileStorage/LocalDiskStorage";
import { S3Storage } from "tenshi/services/FileStorage/S3Storage";

let storage: IFileStorage | null = null;
/** true when the application set its own storage (setFileStorage): a configuration change keeps it */
let custom = false;

/**
 * The file storage of FILE_STORAGE.PROVIDER: "local" (default, FILE_STORAGE.LOCAL.PATH) or "s3"
 * (FILE_STORAGE.AWS). Created once.
 */
export function getFileStorage(): IFileStorage {
    if (storage === null) {
        const config = ConfigManager.getInstance().getConfig();
        storage = config.FILE_STORAGE.PROVIDER === "s3"
            ? new S3Storage(config.FILE_STORAGE.AWS)
            : new LocalDiskStorage(resolveStorageRoot(config.FILE_STORAGE.LOCAL?.PATH));
    }
    return storage;
}

/** Replaces the storage (an application's own implementation, or a test double). null = default again. */
export function setFileStorage(customStorage: IFileStorage | null): void {
    storage = customStorage;
    custom = customStorage !== null;
}

/**
 * The configuration changed while the server runs: the next getFileStorage() builds the storage of
 * FILE_STORAGE again (a storage set with setFileStorage is kept).
 */
export function refreshFileStorageFromConfig(): void {
    if (!custom) {
        storage = null;
    }
}
