/*
    Maintenance of the RAG tables (npm run rag:rebuild-fulltext, npm run doctor).

    The keyword half of the search is the FULLTEXT index of rag_chunks.content. If MariaDB is stopped
    abruptly (a power cut, kill -9), InnoDB recovers the table, but that index can come back empty or
    out of date: the search by words finds nothing while the rows are all there. OPTIMIZE TABLE makes
    the table again and builds its indexes from the rows, so the FULLTEXT index is complete. It never
    deletes or changes a row; the count before and after proves it.

    This is maintenance of a table that exists, so it works with the module ai turned off too (the table stays when a module is
    turned off): it uses the name of the table and raw SQL, never the entities of the module. The logic is in RagFulltextIndex.ts
    (no imports, so the setup of the tests can use it); this file runs it on the DataSource of the application.
*/
import type { DataSource } from "typeorm";
import { Database } from "tenshi/persistance/TypeORMConnection";
import {
    FulltextRebuild, RagFulltextHealth, ragFulltextHealthWith, rebuildRagFulltextWith, repairRagFulltextIfDamagedWith
} from "tenshi/ai/rag/RagFulltextIndex";

export { RAG_CHUNKS_TABLE, wordToLookFor } from "tenshi/ai/rag/RagFulltextIndex";
export type { FulltextRebuild, RagFulltextHealth } from "tenshi/ai/rag/RagFulltextIndex";

/** The exact command that repairs the index (what the messages say). */
export const RAG_REBUILD_COMMAND = "npm run rag:rebuild-fulltext";

const runOn = (dataSource: DataSource) => (sql: string, params?: unknown[]) => dataSource.query(sql, params as any[] | undefined);

/** The FULLTEXT index of the RAG is a MySQL / MariaDB feature (other engines search by their own means). */
function hasFulltext(dataSource: DataSource): boolean {
    return dataSource.options.type === "mysql" || dataSource.options.type === "mariadb";
}

/** How the FULLTEXT index of rag_chunks is (see RagFulltextIndex.ts). Only reads. */
export async function ragFulltextHealth(dataSource: DataSource): Promise<RagFulltextHealth> {
    if (!hasFulltext(dataSource)) return { status: "no-data", detail: "the engine of this database has no FULLTEXT index to check" };
    return ragFulltextHealthWith(runOn(dataSource));
}

/** The line that tells how to repair a damaged index (the warning at start and the one of doctor). */
export function ragRepairAdvice(detail: string): string {
    return `The FULLTEXT index of rag_chunks is damaged (${detail}): the search by words can find nothing while the rows are there. ` +
        `Repair it with: ${RAG_REBUILD_COMMAND} (${RAG_REBUILD_COMMAND}:prod after the build). It deletes no row.`;
}

/**
 * The warning at start: when the index is damaged it says so, with the command that repairs it. It never stops the start and never
 * throws (a database that cannot be read is told by other messages). Without a connection it does nothing.
 */
export async function warnIfRagFulltextDamaged(dataSource: DataSource | null = Database.current()): Promise<void> {
    if (dataSource === null) return;
    try {
        const health = await ragFulltextHealth(dataSource);
        if (health.status === "damaged") console.warn(ragRepairAdvice(health.detail));
    } catch {
        // A warning only: the start goes on
    }
}

/** Rebuilds the FULLTEXT index of the chunks of the RAG without losing rows. Works with the module ai off. */
export async function rebuildRagFulltext(dataSource?: DataSource): Promise<FulltextRebuild> {
    return rebuildRagFulltextWith(runOn(dataSource ?? await Database.getInstance()));
}

/** Repairs the index only when it is damaged. Answers whether it rebuilt it. */
export async function repairRagFulltextIfDamaged(dataSource: DataSource): Promise<boolean> {
    return repairRagFulltextIfDamagedWith(runOn(dataSource));
}
