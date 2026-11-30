/*
    Splits a document into chunks for retrieval (RAG).

    Why chunks: an embedding of a whole document mixes all its topics, so a question finds it badly;
    a chunk of a few paragraphs has one topic. The overlap repeats the end of a chunk at the start of
    the next one, so a sentence cut at the border is still whole in one of them.

    The splitting respects the text: paragraphs first, then sentences, then words (only when a
    sentence alone is longer than a chunk). Deterministic: the same text gives the same chunks.
*/

export interface ChunkOptions {
    /** The most characters of a chunk (default 800) */
    size?: number;
    /** Characters repeated from the end of the previous chunk (default 100, less than size) */
    overlap?: number;
}

/** Splits a text that is too long into pieces of at most [size]: sentences, then words, then characters. */
function piecesOf(paragraph: string, size: number): string[] {
    if (paragraph.length <= size) return [paragraph];
    const sentences = paragraph.split(/(?<=[.!?;:])\s+/);
    const pieces: string[] = [];
    for (const sentence of sentences) {
        if (sentence.length <= size) {
            pieces.push(sentence);
            continue;
        }
        let current = "";
        for (const word of sentence.split(" ")) {
            // A single "word" longer than a chunk (a URL, a hash) is cut by characters
            for (let start = 0; start < word.length; start += size) {
                const part = word.slice(start, start + size);
                if (current !== "" && current.length + 1 + part.length > size) {
                    pieces.push(current);
                    current = part;
                } else {
                    current = current === "" ? part : `${current} ${part}`;
                }
            }
        }
        if (current !== "") pieces.push(current);
    }
    return pieces;
}

/** The last [overlap] characters of [text], starting at a whole word. */
function overlapTail(text: string, overlap: number): string {
    if (overlap <= 0 || text.length <= overlap) return overlap > 0 ? text : "";
    const tail = text.slice(text.length - overlap);
    const firstSpace = tail.indexOf(" ");
    return firstSpace >= 0 ? tail.slice(firstSpace + 1) : tail;
}

/** The chunks of [text] (an empty text has none). */
export function chunkText(text: string, options: ChunkOptions = {}): string[] {
    const size = Math.max(50, Math.floor(options.size ?? 800));
    const overlap = Math.min(Math.max(0, Math.floor(options.overlap ?? 100)), Math.floor(size / 2));

    const paragraphs = String(text ?? "")
        .split(/\n\s*\n/)
        .map(paragraph => paragraph.replace(/\s+/g, " ").trim())
        .filter(paragraph => paragraph !== "");

    const chunks: string[] = [];
    let current = "";
    for (const piece of paragraphs.flatMap(paragraph => piecesOf(paragraph, size))) {
        const joined = current === "" ? piece : `${current} ${piece}`;
        if (joined.length <= size) {
            current = joined;
            continue;
        }
        chunks.push(current);
        const tail = overlapTail(current, overlap);
        current = tail !== "" && tail.length + 1 + piece.length <= size ? `${tail} ${piece}` : piece;
    }
    if (current !== "") chunks.push(current);
    return chunks;
}
