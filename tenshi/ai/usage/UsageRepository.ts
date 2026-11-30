import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { AiUsage } from "tenshi/ai/entities/AiUsage";

/** Totals of a set of ai_usage rows. */
export interface UsageTotals {
    calls: number;
    errors: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costUsd: number;
}

/** Reads ai_usage: pages of rows and their totals, for one user or for everybody (null). */
export class UsageRepository extends GenericRepository {
    constructor() {
        super(AiUsage);
    }

    private where(userId: string | null): Record<string, unknown> {
        return userId === null ? {} : { user_id: userId };
    }

    /** A page of rows, newest first. */
    async page(userId: string | null, page: number, size: number): Promise<{ rows: AiUsage[]; total: number }> {
        await this.ready();
        const [rows, total] = await this.getRepository().findAndCount({
            where: this.where(userId), order: { id: "DESC" }, skip: (page - 1) * size, take: size,
        });
        return { rows, total };
    }

    /** The sums of every row (all pages). */
    async totals(userId: string | null): Promise<UsageTotals> {
        await this.ready();
        const query = this.getRepository().createQueryBuilder("entry")
            .select("COUNT(*)", "calls")
            .addSelect("SUM(CASE WHEN entry.status = 'error' THEN 1 ELSE 0 END)", "errors")
            .addSelect("COALESCE(SUM(entry.input_tokens), 0)", "input_tokens")
            .addSelect("COALESCE(SUM(entry.output_tokens), 0)", "output_tokens")
            .addSelect("COALESCE(SUM(entry.total_tokens), 0)", "total_tokens")
            .addSelect("COALESCE(SUM(entry.cost_usd), 0)", "cost_usd");
        if (userId !== null) {
            query.where("entry.user_id = :userId", { userId });
        }
        const row = await query.getRawOne();
        return {
            calls: Number(row?.calls ?? 0),
            errors: Number(row?.errors ?? 0),
            inputTokens: Number(row?.input_tokens ?? 0),
            outputTokens: Number(row?.output_tokens ?? 0),
            totalTokens: Number(row?.total_tokens ?? 0),
            costUsd: Number(row?.cost_usd ?? 0),
        };
    }
}
