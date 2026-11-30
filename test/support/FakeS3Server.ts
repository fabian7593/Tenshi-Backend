import http from 'http';
import crypto from 'crypto';
import { AddressInfo } from 'net';

/*
    A small S3 server for the tests (path style: http://127.0.0.1:port/<bucket>/<key>). It keeps the objects in
    memory and speaks the part of the S3 XML API that Tenshi uses: put, get (with Range), head, delete, delete many,
    and the multipart upload (create, upload part, list parts, complete, abort). Nothing leaves the machine.
*/

interface StoredObject {
    body: Buffer;
    contentType: string;
    metadata: Record<string, string>;
}

interface Multipart {
    key: string;
    contentType: string;
    metadata: Record<string, string>;
    parts: Map<number, Buffer>;
}

export class FakeS3Server {
    readonly objects = new Map<string, StoredObject>();
    readonly uploads = new Map<string, Multipart>();
    /** Every request as "METHOD /path?query", for the tests that check what was asked */
    readonly requests: string[] = [];
    private server: http.Server;
    url = '';

    constructor(readonly bucket: string = 'test-bucket') {
        this.server = http.createServer((req, res) => {
            const chunks: Buffer[] = [];
            req.on('data', chunk => chunks.push(chunk));
            req.on('end', () => this.handle(req, res, Buffer.concat(chunks)));
        });
    }

    async start(): Promise<void> {
        await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
        this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    }

    async stop(): Promise<void> {
        this.server.closeAllConnections?.();
        await new Promise<void>(resolve => this.server.close(() => resolve()));
    }

    /** The bytes of an object, or null */
    get(key: string): Buffer | null {
        return this.objects.get(key)?.body ?? null;
    }

    private xml(res: http.ServerResponse, status: number, body: string): void {
        res.writeHead(status, { 'Content-Type': 'application/xml', 'Content-Length': Buffer.byteLength(body) });
        res.end(body);
    }

    private error(res: http.ServerResponse, status: number, code: string): void {
        this.xml(res, status, `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`);
    }

    private handle(req: http.IncomingMessage, res: http.ServerResponse, body: Buffer): void {
        const url = new URL(req.url!, this.url);
        this.requests.push(`${req.method} ${url.pathname}${url.search}`);
        const key = decodeURIComponent(url.pathname.split('/').slice(2).join('/'));
        const query = url.searchParams;
        const method = req.method;

        const metadata: Record<string, string> = {};
        for (const [name, value] of Object.entries(req.headers)) {
            if (name.startsWith('x-amz-meta-')) metadata[name.slice('x-amz-meta-'.length)] = String(value);
        }
        const contentType = String(req.headers['content-type'] ?? 'application/octet-stream');

        if (method === 'POST' && query.has('delete')) {
            const keys = [...body.toString().matchAll(/<Key>([^<]*)<\/Key>/g)].map(match => match[1]);
            keys.forEach(item => this.objects.delete(item));
            return this.xml(res, 200, `<?xml version="1.0"?><DeleteResult>${keys.map(item => `<Deleted><Key>${item}</Key></Deleted>`).join('')}</DeleteResult>`);
        }
        if (method === 'POST' && query.has('uploads')) {
            const uploadId = crypto.randomBytes(8).toString('hex');
            this.uploads.set(uploadId, { key, contentType, metadata, parts: new Map() });
            return this.xml(res, 200, `<?xml version="1.0"?><InitiateMultipartUploadResult><Bucket>${this.bucket}</Bucket><Key>${key}</Key><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`);
        }
        if (method === 'PUT' && query.has('uploadId') && query.has('partNumber')) {
            const upload = this.uploads.get(query.get('uploadId')!);
            if (!upload) return this.error(res, 404, 'NoSuchUpload');
            upload.parts.set(Number(query.get('partNumber')), body);
            res.writeHead(200, { ETag: `"${crypto.createHash('md5').update(body).digest('hex')}"` });
            return void res.end();
        }
        if (method === 'GET' && query.has('uploadId')) {
            const upload = this.uploads.get(query.get('uploadId')!);
            if (!upload) return this.error(res, 404, 'NoSuchUpload');
            const parts = [...upload.parts.entries()].sort((a, b) => a[0] - b[0]).map(([number, part]) =>
                `<Part><PartNumber>${number}</PartNumber><Size>${part.length}</Size><ETag>"${crypto.createHash('md5').update(part).digest('hex')}"</ETag></Part>`);
            return this.xml(res, 200, `<?xml version="1.0"?><ListPartsResult><Bucket>${this.bucket}</Bucket><Key>${upload.key}</Key><IsTruncated>false</IsTruncated>${parts.join('')}</ListPartsResult>`);
        }
        if (method === 'POST' && query.has('uploadId')) {
            const upload = this.uploads.get(query.get('uploadId')!);
            if (!upload) return this.error(res, 404, 'NoSuchUpload');
            const numbers = [...body.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber>/g)].map(match => Number(match[1]));
            this.objects.set(upload.key, { body: Buffer.concat(numbers.map(number => upload.parts.get(number)!)), contentType: upload.contentType, metadata: upload.metadata });
            this.uploads.delete(query.get('uploadId')!);
            return this.xml(res, 200, `<?xml version="1.0"?><CompleteMultipartUploadResult><Bucket>${this.bucket}</Bucket><Key>${upload.key}</Key><ETag>"done"</ETag></CompleteMultipartUploadResult>`);
        }
        if (method === 'DELETE' && query.has('uploadId')) {
            this.uploads.delete(query.get('uploadId')!);
            res.writeHead(204);
            return void res.end();
        }
        if (method === 'PUT') {
            this.objects.set(key, { body, contentType, metadata });
            res.writeHead(200, { ETag: `"${crypto.createHash('md5').update(body).digest('hex')}"` });
            return void res.end();
        }
        if (method === 'DELETE') {
            this.objects.delete(key);
            res.writeHead(204);
            return void res.end();
        }
        if (method === 'GET' || method === 'HEAD') {
            const object = this.objects.get(key);
            if (!object) {
                if (method === 'HEAD') {
                    res.writeHead(404);
                    return void res.end();
                }
                return this.error(res, 404, 'NoSuchKey');
            }
            const headers: Record<string, string | number> = { 'Content-Type': object.contentType, 'Accept-Ranges': 'bytes' };
            for (const [name, value] of Object.entries(object.metadata)) headers[`x-amz-meta-${name}`] = value;
            let payload = object.body;
            let status = 200;
            const range = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers.range ?? ''));
            if (range) {
                payload = object.body.subarray(Number(range[1]), Number(range[2]) + 1);
                headers['Content-Range'] = `bytes ${range[1]}-${range[2]}/${object.body.length}`;
                status = 206;
            }
            headers['Content-Length'] = payload.length;
            res.writeHead(status, headers);
            return void res.end(method === 'HEAD' ? undefined : payload);
        }
        this.error(res, 400, 'NotImplemented');
    }
}
