/*
    The check of the "header block" convention: a file starts (after its imports) with a block comment that
    says what it does and why. Used by the convention tests of the framework and by the test of the generator,
    so the generated code follows the same rule.
*/

/** Imports, re-exports and line comments may come first; then the block comment. */
export function hasHeaderBlock(text: string): boolean {
    let inImport = false;
    for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
        const line = raw.trim();
        if (inImport) {
            if (/;\s*$/.test(line) || /from\s+["'][^"']+["']/.test(line)) inImport = false;
            continue;
        }
        if (line === '' || line.startsWith('//')) continue;
        if (line.startsWith('/*')) return true;
        const isReExport = /^export\b/.test(line) && !/^export\s+(default\s+)?(abstract\s+)?(async\s+)?(class|function|const|let|interface|type|enum|declare)\b/.test(line);
        if (/^import\b/.test(line) || isReExport) {
            if (!/;\s*$/.test(line) && !/from\s+["'][^"']+["']/.test(line)) inImport = true;
            continue;
        }
        return false;
    }
    return false;
}