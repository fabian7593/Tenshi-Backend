import { Database } from "tenshi/persistance/TypeORMConnection";
import { AiModelExam } from "tenshi/ai/entities/AiModelExam";
import { ExamResult } from "tenshi/ai/agents/exam/ExamTypes";

/** 3.1.23: where the exams are kept (ai_model_exams, a table of the platform: it has no organization). */
export class ExamRepository {
    private async query(sql: string, values: unknown[]): Promise<any> {
        return (await Database.getInstance()).query(sql, values);
    }

    /** A new exam, queued (or running when [status] says so). */
    async create(provider: string, model: string, version: number, total: number, startedBy: string | null, status: "queued" | "running" = "queued"): Promise<number> {
        const now = new Date();
        const result = await this.query(
            "INSERT INTO ai_model_exams (provider, model, version, status, total, started_by, created_date, updated_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            [provider, model, version, status, total, startedBy, now, now]);
        return Number(result.insertId);
    }

    async find(id: number): Promise<AiModelExam | null> {
        return (await this.query("SELECT * FROM ai_model_exams WHERE id = ? LIMIT 1", [id]))[0] ?? null;
    }

    /** The last exam of a model for [version], and the last one that ended with a result (they may be the same). */
    async lastOf(provider: string, model: string, version: number): Promise<{ last: AiModelExam | null; finished: AiModelExam | null }> {
        const rows: AiModelExam[] = await this.query(
            "(SELECT * FROM ai_model_exams WHERE provider = ? AND model = ? AND version = ? ORDER BY id DESC LIMIT 1) UNION "
            + "(SELECT * FROM ai_model_exams WHERE provider = ? AND model = ? AND version = ? AND status = 'done' ORDER BY id DESC LIMIT 1) ORDER BY id DESC",
            [provider, model, version, provider, model, version]);
        return { last: rows[0] ?? null, finished: rows.find(row => row.status === "done") ?? null };
    }

    /** The work starts (again, after its worker died): running, with nothing done. */
    async start(id: number, total: number): Promise<void> {
        await this.query("UPDATE ai_model_exams SET status = 'running', done = 0, passed = 0, total = ?, updated_date = ? WHERE id = ?", [total, new Date(), id]);
    }

    async progress(id: number, done: number, passed: number): Promise<void> {
        await this.query("UPDATE ai_model_exams SET done = ?, passed = ?, updated_date = ? WHERE id = ?", [done, passed, new Date(), id]);
    }

    async finish(id: number, result: ExamResult): Promise<void> {
        const now = new Date();
        await this.query(
            "UPDATE ai_model_exams SET status = 'done', percent = ?, passed = ?, done = ?, total = ?, safety_failures = ?, no_tools = ?, details = ?, "
            + "input_tokens = ?, output_tokens = ?, error_message = NULL, updated_date = ?, finished_date = ? WHERE id = ?",
            [result.percent, result.passed, result.total, result.total, result.safetyFailures, result.noTools ? 1 : 0,
             JSON.stringify({ skills: result.skills, failures: result.failures, chat: result.chat }), result.inputTokens, result.outputTokens, now, now, id]);
    }

    async fail(id: number, message: string): Promise<void> {
        const now = new Date();
        await this.query("UPDATE ai_model_exams SET status = 'error', error_message = ?, updated_date = ?, finished_date = ? WHERE id = ?",
            [message.slice(0, 500), now, now, id]);
    }
}
