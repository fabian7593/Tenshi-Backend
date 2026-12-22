import crypto from "crypto";
import fs from "fs";
import path from "path";
import { Readable } from "stream";
import type { Request, Response } from "express";
import ConfigManager from "tenshi/config/ConfigManager";
import { readCorsSettings } from "tenshi/middlewares/CorsHandlerMiddleware";
import { resolveStorageRoot } from "tenshi/services/FileStorage/LocalDiskStorage";
import { getPermissionService } from "tenshi/rbac/PermissionService";
import { chunkSizeBytes, maxFileBytesOf, uploadsProblems } from "tenshi/uploads/UploadSettings";
import { UploadError, UploadMetadata, uploadIdOf, uploadService } from "tenshi/uploads/UploadService";
import { TenantRequiredError } from "tenshi/tenancy/TenantContext";

/*
    The tus server inside Tenshi: resumable uploads at /uploads/files, with the official
    packages @tus/server and its stores, no other server:

        FILE_STORAGE.PROVIDER "local" -> @tus/file-store    the file grows inside FILE_STORAGE.LOCAL.PATH/uploads
        FILE_STORAGE.PROVIDER "s3"    -> @tus/s3-store      a multipart upload; UPLOADS.CHUNK_SIZE_MB (5 or more) is its part size

    The route goes through the same chain as any other (rate limit, API key, JWT) and then asks for
    the permission upload.create. Every request on an existing upload must belong to the user that
    created it, in its organization (multi-tenant): another user or organization gets a 404.

    Checksums: the stores of tus 2 no longer verify the header Upload-Checksum, so this file does it:
    a part sent with "Upload-Checksum: sha256 <base64>" (sha1, sha256, sha384, sha512 or md5) is read
    into memory (at most twice UPLOADS.CHUNK_SIZE_MB: the size of a part, not of the file), compared,
    and a wrong one is refused with 460 before a byte is stored. The checksum of the whole file is
    checked when the last part arrives (UploadService.finish).

    The packages are optional dependencies: without them the route answers 503. The store, the part
    size and the folder are rebuilt when UPLOADS or FILE_STORAGE change, so the settings apply without
    a restart.
*/

/** The address of the tus endpoint. */
export const TUS_PATH = "/uploads/files";

/** The permission to create and continue uploads. */
export const UPLOAD_CREATE_PERMISSION = "upload.create";

/** The status tus uses for a part whose checksum does not match. */
const CHECKSUM_MISMATCH_STATUS = 460;

const TUS_ID = /^[a-f0-9]{32}$/;

/** The algorithms of Upload-Checksum and the ones of Node.js. */
const CHECKSUM_ALGORITHMS: Record<string, string> = { sha1: "sha1", sha256: "sha256", sha384: "sha384", sha512: "sha512", md5: "md5" };

/** The pieces of the tus server of the packages (loaded only when used). */
interface TusServerLike {
    handleWeb(request: globalThis.Request): Promise<globalThis.Response>;
    datastore: { remove(id: string): Promise<void> };
}

/** Who makes each request that is inside tus (the hooks of the server read it). */
const userOfRequest = new WeakMap<object, string>();

/** The error that stops a tus request with a status and a text (what @tus/server reads). */
function refusal(error: UploadError): { status_code: number; body: string } {
    return { status_code: error.statusCode, body: `${error.message}\n` };
}

/** Loads a tus package, or fails with a message that says what to install. */
function requireTus(name: string): any {
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        return require(name);
    } catch {
        throw new UploadError("INVALID_REQUEST", `Resumable uploads need the optional package ${name} (npm install ${name}) and Node.js 22.13 or newer`, 503);
    }
}

/** The tus metadata of an upload as plain text values (tus decoded the base64 already). */
function metadataOf(upload: { metadata?: Record<string, string | null> }): UploadMetadata {
    return { ...(upload.metadata ?? {}) };
}

/** Builds the store of the storage in use. */
function createStore(): any {
    const config = ConfigManager.getInstance().getConfig();
    if (config.FILE_STORAGE.PROVIDER === "s3") {
        // S3 refuses parts under 5 MB: the hot reload refuses such a setting, and a code that sets it anyway stops here
        const problems = uploadsProblems(config);
        if (problems.length > 0) throw new UploadError("INVALID_REQUEST", problems[0], 503);
        const { S3Store } = requireTus("@tus/s3-store");
        const aws = config.FILE_STORAGE.AWS;
        return new S3Store({
            partSize: chunkSizeBytes(config),
            s3ClientConfig: {
                bucket: aws.BUCKET_NAME,
                region: aws.REGION || "us-east-1",
                endpoint: aws.ENDPOINT || undefined,
                forcePathStyle: aws.FORCE_PATH_STYLE === true,
                // Only when the service asks for them: S3-compatible services (MinIO, R2...) refuse the checksum trailers the SDK adds by default
                requestChecksumCalculation: "WHEN_REQUIRED",
                responseChecksumValidation: "WHEN_REQUIRED",
                credentials: aws.ACCESS_KEY && aws.SECRET_ACCESS_KEY
                    ? { accessKeyId: aws.ACCESS_KEY, secretAccessKey: aws.SECRET_ACCESS_KEY }
                    : undefined,
            },
        });
    }
    const { FileStore } = requireTus("@tus/file-store");
    const directory = resolveStorageRoot(config.FILE_STORAGE.LOCAL?.PATH);
    fs.mkdirSync(path.join(directory, "uploads"), { recursive: true });
    return new FileStore({ directory });
}

/** The settings that make a tus server different from another: when they change the server is built again. */
function signatureOf(): string {
    const config = ConfigManager.getInstance().getConfig();
    return JSON.stringify([config.FILE_STORAGE.PROVIDER, config.FILE_STORAGE.LOCAL?.PATH, config.FILE_STORAGE.AWS, config.UPLOADS.CHUNK_SIZE_MB]);
}

/** What the hooks do with a refusal of the service: tus reads { status_code, body }. */
async function guarded<T>(work: () => Promise<T>): Promise<T> {
    try {
        return await work();
    } catch (error) {
        // Somebody outside of every company has no uploads there: a refusal, never a fault of the server
        if (error instanceof TenantRequiredError) throw refusal(new UploadError("INVALID_REQUEST", "The files belong to a company: choose one first (POST /me/organization)", 403));
        throw error instanceof UploadError ? refusal(error) : error;
    }
}

/** The purpose of a request on an existing upload, by its method. */
function purposeOf(method: string): "ask" | "part" | "end" {
    return method === "PATCH" ? "part" : method === "DELETE" ? "end" : "ask";
}

function createServer(): TusServerLike {
    const { Server, EVENTS } = requireTus("@tus/server");
    const service = uploadService();
    const cors = readCorsSettings();
    const server = new Server({
        path: TUS_PATH,
        datastore: createStore(),
        relativeLocation: true,
        respectForwardedHeaders: ConfigManager.getInstance().getConfig().SERVER.TRUST_PROXY !== false,
        // Their CORS answers must match the ones of the API (SERVER.CORS), never "*" with credentials
        allowedOrigins: (origin: string) => readCorsSettings().allowedOrigins.includes(origin),
        allowedCredentials: cors.allowCredentials,
        // A finished upload is a document now: tus can never delete it
        disableTerminationForFinishedUploads: true,
        namingFunction: () => `uploads/${crypto.randomBytes(16).toString("hex")}`,
        getFileIdFromRequest: (_req: unknown, lastPath?: string) => (lastPath !== undefined && TUS_ID.test(lastPath) ? `uploads/${lastPath}` : undefined),
        generateUrl: (_req: unknown, options: { path: string; id: string }) => `${options.path}/${uploadIdOf(options.id)}`,
        // The limit of the plan of the user at the creation (every part is checked again in onIncomingRequest)
        maxSize: async (req: object) => maxFileBytesOf(userOfRequest.get(req)!),
        onIncomingRequest: async (req: { method: string }, tusId: string) => {
            // Creation has no row yet; every other request belongs to the owner of the upload
            if (req.method !== "POST") {
                await guarded(() => service.assertWritable({ userId: userOfRequest.get(req)!, scope: "own" }, uploadIdOf(tusId), purposeOf(req.method)));
            }
        },
        onUploadCreate: async (req: object, upload: any) => {
            await guarded(() => service.register(userOfRequest.get(req)!, upload.id, upload.size, metadataOf(upload)));
            return {};
        },
        onUploadFinish: async (_req: object, upload: any) => {
            await guarded(() => service.finish(uploadIdOf(upload.id), (tusId) => server.datastore.remove(tusId)));
            return {};
        },
    });
    // The client ended an unfinished upload with the DELETE of tus
    server.on(EVENTS.POST_TERMINATE, (_req: unknown, _res: unknown, tusId: string) => {
        service.markCanceled(uploadIdOf(tusId)).catch(() => undefined);
    });
    return server;
}

let current: { signature: string; server: TusServerLike } | null = null;

/** The tus server for the settings in use (built on first use, and again when they change). */
export function getTusServer(): TusServerLike {
    const signature = signatureOf();
    if (current === null || current.signature !== signature) {
        current = { signature, server: createServer() };
    }
    return current.server;
}

/** Deletes the pieces of an upload of the store in use (the cancel of the user, the cleanup job). */
export async function deleteTusFile(tusId: string): Promise<void> {
    await getTusServer().datastore.remove(tusId);
}

/** Tests only: build the server again. */
export function resetTusServerForTests(): void {
    current = null;
}

/** The request of Express as the web Request tus reads (the body is streamed, or given when it was read already). */
function toWebRequest(req: Request, body: Buffer | null): globalThis.Request {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
        if (Array.isArray(value)) value.forEach(item => headers.append(name, item));
        else if (value !== undefined) headers.set(name, value);
    }
    const init: Record<string, unknown> = { method: req.method, headers };
    if (req.method === "POST" || req.method === "PATCH") {
        init.body = body ?? Readable.toWeb(req);
        init.duplex = "half";
    }
    return new Request(`${req.protocol}://${req.get("host") ?? "localhost"}${req.originalUrl}`, init);
}

/** What readCheckedPart decides: the bytes of the part (checked), or the answer that refuses it. */
type CheckedPart = { body: Buffer } | { status: number; text: string };

/** Reads a part that came with Upload-Checksum and compares it (see the top of this file). */
async function readCheckedPart(req: Request, header: string): Promise<CheckedPart> {
    const [name, expected] = header.trim().split(/\s+/);
    const algorithm = CHECKSUM_ALGORITHMS[String(name).toLowerCase()];
    if (algorithm === undefined || !expected) return { status: 400, text: "Unsupported checksum algorithm\n" };

    const limit = 2 * chunkSizeBytes();
    const length = Number(req.headers["content-length"]);
    if (!Number.isInteger(length) || length > limit) {
        return { status: 413, text: `A part with a checksum must declare its size and be at most ${limit} bytes (2 x UPLOADS.CHUNK_SIZE_MB)\n` };
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    if (crypto.createHash(algorithm).update(body).digest("base64") !== expected) {
        return { status: CHECKSUM_MISMATCH_STATUS, text: "Checksum Mismatch\n" };
    }
    return { body };
}

/** Writes the answer of tus in the answer of Express. */
async function sendWebResponse(res: Response, response: globalThis.Response): Promise<void> {
    res.status(response.status);
    response.headers.forEach((value, name) => res.setHeader(name, value));
    res.end(await response.text());
}

/**
 * The handler of /uploads/files and /uploads/files/:id: the permission, the checksum of a part, then
 * the tus server. The new offset of a part is recorded before the answer, so the progress that the
 * client asks for next is already there.
 */
export async function handleTusRequest(req: Request, res: Response): Promise<void> {
    const jwt = res.locals.jwtData;
    const role: string | null = jwt?.role ?? null;
    const decision = role ? await getPermissionService().check(role, UPLOAD_CREATE_PERMISSION) : { allowed: false };
    if (!decision.allowed) {
        res.status(403).type("text/plain").send("Forbidden\n");
        return;
    }

    let server: TusServerLike;
    try {
        server = getTusServer();
    } catch (error) {
        const refused = error instanceof UploadError ? error : new UploadError("INVALID_REQUEST", "Resumable uploads are not available", 503);
        res.status(refused.statusCode).type("text/plain").send(`${refused.message}\n`);
        return;
    }

    // The parsers of the API already read a JSON or a form: tus only takes raw bytes, so its body is not there to be read
    if (req.method === "PATCH" && req.readableEnded && Number(req.headers["content-length"] ?? 0) > 0) {
        res.status(415).type("text/plain").send("The parts of a file are sent as application/offset+octet-stream\n");
        return;
    }

    let body: Buffer | null = null;
    const checksum = req.headers["upload-checksum"];
    if (req.method === "PATCH" && typeof checksum === "string") {
        const checked = await readCheckedPart(req, checksum);
        if ("status" in checked) {
            res.status(checked.status).type("text/plain").send(checked.text);
            return;
        }
        body = checked.body;
    }

    const webRequest = toWebRequest(req, body);
    userOfRequest.set(webRequest, String(jwt.id));
    const response = await server.handleWeb(webRequest);

    const offset = response.headers.get("Upload-Offset");
    if (req.method === "PATCH" && response.status < 300 && offset !== null) {
        await uploadService().recordProgress(String(req.path.split("/").pop()), Number(offset));
    }
    await sendWebResponse(res, response);
}
