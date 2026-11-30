import { Upload } from "tenshi/entity/Upload";

/*
    What happens to a file when its upload ends. The default target "document" (registered by the
    module uploads) saves it as a row of the documents table; an application registers its own:

        registerUploadTarget("avatar", async (upload) => { ...; return avatarRow.id; });

    and the client names it when it creates the upload: Upload-Metadata "target <base64 of avatar>".
    The target runs once, when the last byte arrived and the checksum (if announced) is right. What it
    returns (the id of what it made) is kept in uploads.target_id.
*/

export type UploadTarget = (upload: Upload, metadata: Record<string, string>) => Promise<string | number | null>;

/** The name of the target when the client does not choose one. */
export const DEFAULT_UPLOAD_TARGET = "document";

const targets = new Map<string, UploadTarget>();

/** Registers (or replaces) the target [name]. */
export function registerUploadTarget(name: string, target: UploadTarget): void {
    if (!/^[a-z][a-z0-9_-]{0,49}$/.test(name)) {
        throw new Error("An upload target name is lowercase letters, digits, \"_\" or \"-\" (at most 50)");
    }
    targets.set(name, target);
}

export function uploadTarget(name: string): UploadTarget | null {
    return targets.get(name) ?? null;
}

export function hasUploadTarget(name: string): boolean {
    return targets.has(name);
}

/** Tests only: forget the targets. */
export function clearUploadTargets(): void {
    targets.clear();
}
