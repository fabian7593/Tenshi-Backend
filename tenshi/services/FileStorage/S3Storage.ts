import { Readable } from "stream";
import { ByteRange, FileDownload, FileInfo, IFileStorage, SaveFileOptions, StoredFile, assertSafeKey, contentTypeOf } from "tenshi/services/FileStorage/IFileStorage";

/** The settings of FILE_STORAGE.AWS this storage uses. */
export interface S3StorageSettings {
    BUCKET_NAME: string;
    REGION: string;
    ACCESS_KEY?: string;
    SECRET_ACCESS_KEY?: string;
    /** Prefix of the public files ("/PublicFiles/") */
    PUBLIC_FOLDER?: string;
    /** Minutes of the signed URLs of private files */
    MINUTES_LIMIT_PRIVATE_FILE?: number;
    /** S3-compatible endpoint (MinIO, R2...); empty = AWS */
    ENDPOINT?: string;
    FORCE_PATH_STYLE?: boolean;
}

/** The part of the AWS SDK v3 client this class uses (a fake one in the tests). */
export interface S3ClientLike {
    send(command: any): Promise<any>;
}

/**
 * AWS S3 (SDK v3) or an S3-compatible service. The SDK is loaded only when this storage is used.
 * Without ACCESS_KEY / SECRET_ACCESS_KEY the default AWS credential chain is used (IAM role,
 * environment variables, shared files).
 */
export class S3Storage implements IFileStorage {
    readonly provider = "s3" as const;
    private readonly settings: S3StorageSettings;
    private readonly client: S3ClientLike;
    private readonly sdk: any;
    private readonly presign: ((client: any, command: any, options: { expiresIn: number }) => Promise<string>) | null;

    constructor(settings: S3StorageSettings, client?: S3ClientLike, presign?: S3Storage["presign"]) {
        if (!settings.BUCKET_NAME) {
            throw new Error("FILE_STORAGE.AWS.BUCKET_NAME is empty (needed by FILE_STORAGE.PROVIDER = \"s3\")");
        }
        this.settings = settings;
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        this.sdk = require("@aws-sdk/client-s3");
        this.client = client ?? new this.sdk.S3Client({
            region: settings.REGION || "us-east-1",
            endpoint: settings.ENDPOINT || undefined,
            forcePathStyle: settings.FORCE_PATH_STYLE === true,
            // The SDK v3 adds a CRC checksum to every request by default (since 3.729); many S3-compatible services
            // (MinIO, Ceph, R2...) do not accept it. With a custom endpoint it is only sent where S3 requires it.
            ...(settings.ENDPOINT ? { requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED" } : {}),
            credentials: settings.ACCESS_KEY && settings.SECRET_ACCESS_KEY
                ? { accessKeyId: settings.ACCESS_KEY, secretAccessKey: settings.SECRET_ACCESS_KEY }
                : undefined,
        });
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        this.presign = presign ?? require("@aws-sdk/s3-request-presigner").getSignedUrl;
    }

    /** "PublicFiles/" from "/PublicFiles/" (no leading slash, one trailing slash). */
    private publicPrefix(): string {
        const prefix = String(this.settings.PUBLIC_FOLDER ?? "").replace(/^\/+|\/+$/g, "");
        return prefix === "" ? "" : `${prefix}/`;
    }

    /** The address of a public object. */
    publicUrlOf(key: string): string {
        const bucket = encodeURIComponent(this.settings.BUCKET_NAME);
        const path = key.split("/").map(encodeURIComponent).join("/");

        if (!this.settings.ENDPOINT) {
            // AWS: virtual-hosted style
            return `https://${bucket}.s3.${this.settings.REGION || "us-east-1"}.amazonaws.com/${path}`;
        }

        const endpoint = this.settings.ENDPOINT.replace(/\/+$/, "");
        if (this.settings.FORCE_PATH_STYLE) {
            // http://host:9000/bucket/key (MinIO and most compatible services)
            return `${endpoint}/${bucket}/${path}`;
        }
        // https://bucket.host/key
        const virtualHost = endpoint.replace("://", `://${bucket}.`);
        return `${virtualHost}/${path}`;
    }

    async save(key: string, content: Buffer, options: SaveFileOptions = {}): Promise<StoredFile> {
        const objectKey = options.isPublic ? `${this.publicPrefix()}${assertSafeKey(key)}` : assertSafeKey(key);
        const contentType = options.contentType || contentTypeOf(key);
        await this.client.send(new this.sdk.PutObjectCommand({
            Bucket: this.settings.BUCKET_NAME,
            Key: objectKey,
            Body: content,
            ContentType: contentType,
        }));
        return { key: objectKey, size: content.length, contentType, publicUrl: options.isPublic ? this.publicUrlOf(objectKey) : null };
    }

    async read(key: string, range?: ByteRange): Promise<FileDownload | null> {
        try {
            const result = await this.client.send(new this.sdk.GetObjectCommand({
                Bucket: this.settings.BUCKET_NAME, Key: assertSafeKey(key),
                Range: range ? `bytes=${range.start}-${range.end}` : undefined,
            }));
            const body = result.Body;
            const stream: Readable = body instanceof Readable ? body : Readable.from(body as any);
            return { stream, contentType: result.ContentType || contentTypeOf(key), size: typeof result.ContentLength === "number" ? result.ContentLength : null };
        } catch (error: any) {
            if (error?.name === "NoSuchKey" || error?.$metadata?.httpStatusCode === 404) return null;
            throw error;
        }
    }

    async stat(key: string): Promise<FileInfo | null> {
        try {
            const result = await this.client.send(new this.sdk.HeadObjectCommand({ Bucket: this.settings.BUCKET_NAME, Key: assertSafeKey(key) }));
            return { size: Number(result.ContentLength ?? 0), contentType: result.ContentType || contentTypeOf(key) };
        } catch (error: any) {
            if (error?.name === "NotFound" || error?.name === "NoSuchKey" || error?.$metadata?.httpStatusCode === 404) return null;
            throw error;
        }
    }

    async exists(key: string): Promise<boolean> {
        try {
            await this.client.send(new this.sdk.HeadObjectCommand({ Bucket: this.settings.BUCKET_NAME, Key: assertSafeKey(key) }));
            return true;
        } catch (error: any) {
            if (error?.name === "NotFound" || error?.name === "NoSuchKey" || error?.$metadata?.httpStatusCode === 404) return false;
            throw error;
        }
    }

    async delete(key: string): Promise<boolean> {
        const existed = await this.exists(key);
        if (existed) {
            await this.client.send(new this.sdk.DeleteObjectCommand({ Bucket: this.settings.BUCKET_NAME, Key: assertSafeKey(key) }));
        }
        return existed;
    }

    async getTemporaryUrl(key: string, minutes?: number): Promise<string | null> {
        const expiresInMinutes = minutes ?? this.settings.MINUTES_LIMIT_PRIVATE_FILE ?? 60;
        const command = new this.sdk.GetObjectCommand({ Bucket: this.settings.BUCKET_NAME, Key: assertSafeKey(key) });
        // At most 7 days (the limit of signature v4)
        const expiresIn = Math.min(Math.max(60, Math.round(expiresInMinutes * 60)), 7 * 24 * 3600);
        return this.presign!(this.client, command, { expiresIn });
    }
}
