/*
    The FULLTEXT index of rag_chunks, with no imports of the framework: it needs only a function that runs one SQL statement. That way the
    same code serves the application (a DataSource), `doctor`, the warning at start and the setup of the tests (a plain mysql2
    connection, before the aliases of the framework exist). RagMaintenance.ts is the face the application uses.

    The index is the keyword half of the search of the RAG. After an abrupt shutdown of MariaDB it can come back empty or out of date:
    the search by words finds nothing while the rows are all there. OPTIMIZE TABLE builds it again from the rows; it never deletes or
    changes a row (the count before and after proves it).
*/

/** The table of the chunks of the RAG (the entity RagChunk). */
export const RAG_CHUNKS_TABLE = "rag_chunks";

/** Runs one statement with its parameters and answers the rows (what DataSource.query does). */
export type SqlRunner = (sql: string, params?: unknown[]) => Promise<any>;

/** How the FULLTEXT index of rag_chunks is: ok, damaged (rows it cannot find), or nothing to check (no table, no rows, no word to look for). */
export interface RagFulltextHealth {
    status: "ok" | "damaged" | "no-table" | "no-data";
    /** Why, in one line (never a value of a row) */
    detail: string;
}

export interface FulltextRebuild {
    table: string;
    rowsBefore: number;
    rowsAfter: number;
    /** What the database said about the rebuild (OPTIMIZE TABLE answers a few lines) */
    messages: string[];
}

/** Words the FULLTEXT search ignores (the stopwords of InnoDB) or that are too common to prove anything. */
const IGNORED_WORDS = new Set(["about", "where", "which", "their", "there", "these", "those", "would", "could", "should", "other", "after", "before"]);

/** A word of [text] that the FULLTEXT index must hold (letters and digits only, 5 to 30 characters), or null. */
export function wordToLookFor(text: string): string | null {
    for (const word of String(text ?? "").split(/[^\p{L}\p{N}]+/u)) {
        if (word.length >= 5 && word.length <= 30 && /^\p{L}/u.test(word) && !IGNORED_WORDS.has(word.toLowerCase())) return word;
    }
    return null;
}

/** Whether the table exists in the database of the connection. */
export async function ragTableExists(run: SqlRunner): Promise<boolean> {
    const found = await run("SELECT COUNT(*) AS total FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?", [RAG_CHUNKS_TABLE]);
    return Number(found?.[0]?.total) > 0;
}

/**
 * Whether the FULLTEXT index of rag_chunks finds what the table holds: it takes a word of each of the newest chunks and looks for that
 * very chunk with MATCH ... AGAINST. A chunk the index does not find by its own word means the index is damaged (an abrupt shutdown of
 * MariaDB, or the index was dropped). The word in some other chunk proves nothing: after an abrupt shutdown the old rows can still be
 * found while the new ones are not (they get the numbers of rows the index holds as deleted). It only reads; it never changes a row.
 */
export async function ragFulltextHealthWith(run: SqlRunner): Promise<RagFulltextHealth> {
    if (!(await ragTableExists(run))) return { status: "no-table", detail: `the table ${RAG_CHUNKS_TABLE} does not exist` };

    const rows: Array<{ id: string | number; content: string }> = await run(`SELECT id, content FROM \`${RAG_CHUNKS_TABLE}\` ORDER BY id DESC LIMIT 25`);
    let checked = 0;
    for (const row of rows) {
        const word = wordToLookFor(row.content);
        if (word === null) continue;
        try {
            const found = await run(`SELECT COUNT(*) AS total FROM \`${RAG_CHUNKS_TABLE}\` WHERE id = ? AND MATCH(content) AGAINST (? IN BOOLEAN MODE)`, [row.id, `"${word}"`]);
            if (Number(found?.[0]?.total) === 0) {
                return { status: "damaged", detail: "a word that is in a chunk is not found by the FULLTEXT index" };
            }
            checked++;
        } catch (error: any) {
            // "Can't find FULLTEXT index matching the column list": the index is not there
            return { status: "damaged", detail: `the FULLTEXT index cannot be used (${String(error?.code ?? error?.errno ?? "error")})` };
        }
    }
    return checked > 0
        ? { status: "ok", detail: "the FULLTEXT index finds the words of the chunks" }
        : { status: "no-data", detail: "there is no chunk with a word to check" };
}

/** Rebuilds the FULLTEXT index (OPTIMIZE TABLE) and proves with the row count that no row was lost. */
export async function rebuildRagFulltextWith(run: SqlRunner): Promise<FulltextRebuild> {
    const table = RAG_CHUNKS_TABLE;
    if (!(await ragTableExists(run))) {
        throw new Error(`The table ${table} does not exist: the module ai was never installed in this database, so there is nothing to rebuild.`);
    }
    const count = async () => Number((await run(`SELECT COUNT(*) AS total FROM \`${table}\``))[0].total);
    const rowsBefore = await count();
    const answer: Array<Record<string, unknown>> = await run(`OPTIMIZE TABLE \`${table}\``);
    const messages = answer.map(row => `${row.Msg_type}: ${row.Msg_text}`);
    const failed = answer.find(row => String(row.Msg_type).toLowerCase() === "error");
    if (failed) throw new Error(`OPTIMIZE TABLE ${table} failed: ${failed.Msg_text}`);
    const rowsAfter = await count();
    if (rowsAfter !== rowsBefore) {
        throw new Error(`${table} had ${rowsBefore} rows and now has ${rowsAfter}: stop the application and check the database`);
    }
    return { table, rowsBefore, rowsAfter, messages };
}

/** Repairs the index only when it is damaged. Answers whether it rebuilt it. */
export async function repairRagFulltextIfDamagedWith(run: SqlRunner): Promise<boolean> {
    const health = await ragFulltextHealthWith(run);
    if (health.status !== "damaged") return false;
    await rebuildRagFulltextWith(run);
    return true;
}
