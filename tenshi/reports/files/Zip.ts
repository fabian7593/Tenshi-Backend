import { crc32, deflateRawSync } from "zlib";

/*
    3.1.25: a ZIP file in memory, what Excel (.xlsx) and PowerPoint (.pptx) files are inside. Only what they need: names in
    ASCII, deflate, no folders, files of the same moment. No dependency.
*/

const DOS_TIME = 0;
/** 1 January 1980, the first day of a ZIP: the same content is always the same file. */
const DOS_DATE = (1 << 5) | 1;

export function zipOf(files: ReadonlyMap<string, string | Buffer>): Buffer {
    const parts: Buffer[] = [];
    const directory: Buffer[] = [];
    let offset = 0;
    for (const [name, content] of files) {
        const data = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
        const packed = deflateRawSync(data);
        const path = Buffer.from(name, "ascii");
        const fields = Buffer.alloc(26);
        fields.writeUInt16LE(20, 0); // the version that reads it
        fields.writeUInt16LE(0, 2);
        fields.writeUInt16LE(8, 4); // deflate
        fields.writeUInt16LE(DOS_TIME, 6);
        fields.writeUInt16LE(DOS_DATE, 8);
        fields.writeUInt32LE(crc32(data), 10);
        fields.writeUInt32LE(packed.length, 14);
        fields.writeUInt32LE(data.length, 18);
        fields.writeUInt16LE(path.length, 22);
        fields.writeUInt16LE(0, 24);
        const local = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), fields, path, packed]);
        const entry = Buffer.alloc(46);
        entry.write("PK\x01\x02", 0, "latin1");
        entry.writeUInt16LE(20, 4);
        fields.copy(entry, 6, 0, 26);
        entry.writeUInt32LE(offset, 42);
        directory.push(entry, path);
        parts.push(local);
        offset += local.length;
    }
    const index = Buffer.concat(directory);
    const end = Buffer.alloc(22);
    end.write("PK\x05\x06", 0, "latin1");
    end.writeUInt16LE(files.size, 8);
    end.writeUInt16LE(files.size, 10);
    end.writeUInt32LE(index.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...parts, index, end]);
}

/** [text] inside an XML file: its signs escaped, and without the control characters XML does not have. */
export function xmlText(text: string): string {
    // eslint-disable-next-line no-control-regex
    return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "")
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
