import type { DataSource } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { ragFulltextHealth, ragRepairAdvice } from "tenshi/ai/rag/RagMaintenance";
import { receiptFontProblems, receiptFontWarnings } from "tenshi/payments/ReceiptFonts";
import { seatPricingAvailable } from "tenshi/billing/SeatPricing";
import { databaseFamily } from "tenshi/persistance/DatabaseErrors";
import { engineSettingProblems, engineVersionProblem } from "tenshi/persistance/EngineCheck";

/*
    `npm run doctor`: reads the configuration and the database it points to and tells what is damaged or missing, with what repairs it.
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

const familyOf = (dataSource: DataSource) => databaseFamily(String(dataSource.options.type));

/** Whether a table exists, on every engine. */
async function tableExists(dataSource: DataSource, table: string): Promise<boolean> {
    const [tables] = await dataSource.query(
        "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?", [table]);
    return Number(tables.n) > 0;
}

/** The FULLTEXT index of the chunks of the RAG: damaged after an abrupt shutdown of MariaDB. */
const ragFulltextCheck: DoctorCheck = async (dataSource) => {
    if (familyOf(dataSource) !== "mysql") {
        return [{ check: "rag-fulltext", level: "note", message: "nothing to check: only MariaDB and MySQL have this index" }];
    }
    const health = await ragFulltextHealth(dataSource);
    if (health.status === "damaged") return [{ check: "rag-fulltext", level: "problem", message: ragRepairAdvice(health.detail) }];
    if (health.status === "ok") return [{ check: "rag-fulltext", level: "ok", message: "the FULLTEXT index of rag_chunks finds the words of its chunks" }];
    return [{ check: "rag-fulltext", level: "note", message: `nothing to check in rag_chunks: ${health.detail}` }];
};

/** The fonts of the receipt PDF (PAYMENTS.RECEIPTS.FONTS): Chinese and Japanese need one, or their PDF comes in the default language. */
const receiptFontsCheck: DoctorCheck = async () => {
    const config = ConfigManager.getInstance().getConfig();
    const problems = receiptFontProblems(config);
    if (problems.length > 0) return problems.map(message => ({ check: "receipt-fonts", level: "problem" as const, message }));
    const warnings = receiptFontWarnings(config);
    if (warnings.length > 0) return warnings.map(message => ({ check: "receipt-fonts", level: "note" as const, message }));
    return [{ check: "receipt-fonts", level: "ok", message: "every active language can print its receipt PDF" }];
};

/** 2.1r: the prices per seat on sale need seats (multi-tenant mode with TENANCY.SEATS on); without them they are hidden and nobody can buy them. */
const seatPricesCheck: DoctorCheck = async (dataSource) => {
    if (!(await tableExists(dataSource, "plan_prices"))) return [{ check: "seat-prices", level: "note", message: "nothing to check: the module billing is not installed" }];
    const [row] = await dataSource.query("SELECT COUNT(*) AS n FROM plan_prices WHERE per_seat = 1 AND status = 'active' AND is_deleted = 0");
    const count = Number(row.n);
    if (count === 0) return [{ check: "seat-prices", level: "ok", message: "no price is sold per seat" }];
    if (seatPricingAvailable()) return [{ check: "seat-prices", level: "ok", message: `${count} price(s) sold per seat` }];
    return [{ check: "seat-prices", level: "note",
              message: `${count} price(s) per seat are hidden and cannot be bought: they need multi-tenant mode (TENANCY.MODE "multi") with TENANCY.SEATS true. The subscriptions that already have one keep paying their seats` }];
};

/** PostgreSQL and SQL Server: the version of the server and the settings of the database. MariaDB and MySQL need none. */
const engineCheck: DoctorCheck = async (dataSource) => {
    if (familyOf(dataSource) === "mysql") return [];
    const version = await engineVersionProblem(String(dataSource.options.type), sql => dataSource.query(sql));
    const problems = [...(version === null ? [] : [version]), ...await engineSettingProblems(dataSource)];
    if (problems.length > 0) return problems.map(message => ({ check: "engine", level: "problem" as const, message }));
    return [{ check: "engine", level: "ok", message: `the version and the settings of ${dataSource.options.type} are right` }];
};

const CHECKS: ReadonlyArray<DoctorCheck> = [ragFulltextCheck, receiptFontsCheck, seatPricesCheck, engineCheck];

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
