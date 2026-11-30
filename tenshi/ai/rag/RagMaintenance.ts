/*
    Maintenance of the RAG tables (npm run tenshi rag rebuild-fulltext).

    The keyword half of the search is the FULLTEXT index of rag_chunks.content. If MariaDB is stopped
    abruptly (a power cut, kill -9), InnoDB recovers the table, but that index can come back empty or
    out of date: the search by words finds nothing while the rows are all there. OPTIMIZE TABLE makes
    the table again and builds its indexes from the rows, so the FULLTEXT index is complete. It never
    deletes or changes a row; the count before and after proves it.
*/
import { Database } from "tenshi/persistance/TypeORMConnection";
import { RagChunk } from "tenshi/entity/RagChunk";

export interface FulltextRebuild {
    table: string;
    rowsBefore: number;
    rowsAfter: number;
    /** What the database said about the rebuild (OPTIMIZE TABLE answers a few lines) */
    messages: string[];
}

/** Rebuilds the FULLTEXT index of the chunks of the RAG without losing rows. */
export async function rebuildRagFulltext(): Promise<FulltextRebuild> {
    const dataSource = await Database.getInstance();
    const table = dataSource.getMetadata(RagChunk).tableName;
    const count = async () => Number((await dataSource.query(`SELECT COUNT(*) AS total FROM \`${table}\``))[0].total);
    const rowsBefore = await count();
    const answer: Array<Record<string, unknown>> = await dataSource.query(`OPTIMIZE TABLE \`${table}\``);
    const messages = answer.map(row => `${row.Msg_type}: ${row.Msg_text}`);
    const failed = answer.find(row => String(row.Msg_type).toLowerCase() === "error");
    if (failed) throw new Error(`OPTIMIZE TABLE ${table} failed: ${failed.Msg_text}`);
    const rowsAfter = await count();
    if (rowsAfter !== rowsBefore) {
        throw new Error(`${table} had ${rowsBefore} rows and now has ${rowsAfter}: stop the application and check the database`);
    }
    return { table, rowsBefore, rowsAfter, messages };
}