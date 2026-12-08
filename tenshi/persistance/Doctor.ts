import type { DataSource } from "typeorm";
import { ragFulltextHealth, ragRepairAdvice } from "tenshi/ai/rag/RagMaintenance";

/*
    `npm run doctor`: reads the database the configuration points to and tells what is damaged, with the exact command that repairs it.
    It only reads (never writes, never deletes) and never prints a value of a row nor a secret.

    A check is one function that answers findings; to add one, add it to CHECKS.
*/

export interface DoctorFinding {
    /** Short name of the check */
    check: string;
    /** ok: nothing to do; problem: something is damaged (the command exits with 1); note: information */
    level: "ok" | "problem" | "note";
    message: string;
}

type DoctorCheck = (dataSource: DataSource) => Promise<DoctorFinding[]>;

/** The FULLTEXT index of the chunks of the RAG: damaged after an abrupt shutdown of MariaDB. */
const ragFulltextCheck: DoctorCheck = async (dataSource) => {
    const health = await ragFulltextHealth(dataSource);
    if (health.status === "damaged") return [{ check: "rag-fulltext", level: "problem", message: ragRepairAdvice(health.detail) }];
    if (health.status === "ok") return [{ check: "rag-fulltext", level: "ok", message: "the FULLTEXT index of rag_chunks finds the words of its chunks" }];
    return [{ check: "rag-fulltext", level: "note", message: `nothing to check in rag_chunks: ${health.detail}` }];
};

const CHECKS: ReadonlyArray<DoctorCheck> = [ragFulltextCheck];

/** Runs every check on [dataSource]. A check that fails to run is a problem of its own (it never hides the others). */
export async function runDoctor(dataSource: DataSource): Promise<DoctorFinding[]> {
    const findings: DoctorFinding[] = [];
    for (const check of CHECKS) {
        try {
            findings.push(...await check(dataSource));
        } catch (error: any) {
            findings.push({ check: check.name || "check", level: "problem", message: `the check could not run: ${String(error?.code ?? error?.message ?? "error")}` });
        }
    }
    return findings;
}
