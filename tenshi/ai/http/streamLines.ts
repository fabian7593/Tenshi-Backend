/*
    Reads a streamed HTTP body line by line. The providers stream either Server-Sent Events
    ("data: {...}" lines, OpenAI-compatible) or one JSON object per line (Ollama).
*/

/** The chunks of a body: a web ReadableStream (fetch of Node) or any async iterable (tests). */
async function* chunksOf(body: any): AsyncGenerator<Uint8Array | string> {
    if (body && typeof body[Symbol.asyncIterator] === "function") {
        for await (const chunk of body) yield chunk;
        return;
    }
    if (body && typeof body.getReader === "function") {
        const reader = body.getReader();
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) return;
                yield value;
            }
        } finally {
            reader.releaseLock?.();
        }
    }
}

/** The lines of a streamed body, without their line breaks (a line split between chunks is joined). */
export async function* readLines(body: any): AsyncGenerator<string> {
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of chunksOf(body)) {
        buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
            yield buffer.slice(0, newline).replace(/\r$/, "");
            buffer = buffer.slice(newline + 1);
            newline = buffer.indexOf("\n");
        }
    }
    buffer += decoder.decode();
    if (buffer.trim() !== "") {
        yield buffer.replace(/\r$/, "");
    }
}

/**
 * The data of one Server-Sent Events line ("data: {...}" → "{...}"), or null for the other lines
 * (comments, "event:", empty lines that separate events).
 */
export function sseData(line: string): string | null {
    if (!line.startsWith("data:")) return null;
    return line.slice(5).trim();
}
