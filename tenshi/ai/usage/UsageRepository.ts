import { In, SelectQueryBuilder } from "typeorm";
import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { AiUsage } from "tenshi/ai/entities/AiUsage";
import { User } from "tenshi/entity/User";
import { Organization } from "tenshi/entity/Organization";

/** Totals of a set of ai_usage rows. */
export interface UsageTotals {
    calls: number;
    errors: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    /** The credits charged (module credits) */
    credits: number;
    costUsd: number;
    /** 3.2.3: how long an answer took, on average, in milliseconds (the calls that failed do not count) */
    averageMs: number;
}

/**
 * Which rows a read covers. A null field does not filter: { userId: null, organizationId: null }
 * is every row (the platform). [from] is inclusive and [to] exclusive.
 */
export interface UsageFilter {
    userId: string | null;
    organizationId: string | null;
    from?: Date | null;
    to?: Date | null;
}

/** How the summary groups the rows. */
export const USAGE_GROUPS = ["day", "purpose", "profile", "tier", "user", "model", "organization", "prompt"] as const;
export type UsageGroup = typeof USAGE_GROUPS[number];

/**
 * The SQL of the key of each group. A fixed list: the group of a request picks one of these, the text
 * of the request never reaches the query. The day is the date of created_date (the clock of the server).
 */
const GROUP_KEY_SQL: Record<UsageGroup, string> = {
    day: "DATE_FORMAT(entry.created_date, '%Y-%m-%d')",
    purpose: "entry.purpose",
    profile: "entry.profile",
    // 3.1.4: the calls that named a profile themselves have no level
    tier: "COALESCE(entry.tier, '')",
    user: "entry.user_id",
    model: "CONCAT(entry.provider, '/', entry.model)",
    organization: "entry.organization_id",
    // 3.1.10: "ai.chat@3", the key and the version of the prompt (null: calls without a prompt of the registry)
    prompt: "CONCAT(entry.prompt_key, '@', entry.prompt_version)",
};

/** One group of the summary: its key ("2026-12-01", "chat", a user id...) and its totals. */
export interface UsageSummaryRow extends UsageTotals {
    /** null: the rows without one (a call of the system has no user, single mode has no organization) */
    key: string | null;
}

/** The most groups one summary answers (the biggest first, except the days, in order). */
export const USAGE_SUMMARY_MAX_ROWS = 500;

/** Reads ai_usage: pages of rows, their totals and summaries by group, inside a UsageFilter. */
export class UsageRepository extends GenericRepository {
    constructor() {
        super(AiUsage);
    }

    /** A page of rows, newest first. */
    async page(filter: UsageFilter, page: number, size: number): Promise<{ rows: AiUsage[]; total: number }> {
        await this.ready();
        const query = this.filtered(filter).orderBy("entry.id", "DESC").skip((page - 1) * size).take(size);
        const [rows, total] = await query.getManyAndCount();
        return { rows, total };
    }

    /** The sums of every row of [filter] (all pages). */
    async totals(filter: UsageFilter): Promise<UsageTotals> {
        await this.ready();
        const row = await this.withSums(this.filtered(filter)).getRawOne();
        return totalsOf(row);
    }

    /** The sums of the rows of [filter] for each key of [group]. */
    async summary(filter: UsageFilter, group: UsageGroup): Promise<UsageSummaryRow[]> {
        await this.ready();
        const keySql = GROUP_KEY_SQL[group];
        const query = this.withSums(this.filtered(filter))
            .addSelect(keySql, "group_key")
            .groupBy(keySql)
            .limit(USAGE_SUMMARY_MAX_ROWS);
        if (group === "day") {
            query.orderBy("group_key", "ASC");
        } else {
            query.orderBy("credits", "DESC").addOrderBy("total_tokens", "DESC").addOrderBy("group_key", "ASC");
        }
        const rows = await query.getRawMany();
        return rows.map(row => ({ key: row.group_key === null || row.group_key === undefined ? null : String(row.group_key), ...totalsOf(row) }));
    }

    /**
     * A readable name for the keys of the groups "user" (the full name, else the email) and
     * "organization" (its name). The other groups are readable already: an empty map.
     */
    async labels(group: UsageGroup, keys: Array<string | null>): Promise<Map<string, string>> {
        await this.ready();
        const ids = keys.filter((key): key is string => key !== null);
        const labels = new Map<string, string>();
        if (ids.length === 0) return labels;
        if (group === "user") {
            const users = await this.getDataSource().getRepository(User).find({ where: { id: In(ids) }, select: ["id", "first_name", "last_name", "email"] });
            for (const user of users) {
                const name = `${user.first_name ?? ""} ${user.last_name ?? ""}`.trim();
                labels.set(String(user.id), name !== "" ? name : user.email);
            }
        }
        if (group === "organization") {
            const organizations = await this.getDataSource().getRepository(Organization).find({ where: { id: In(ids) }, select: ["id", "name"] });
            for (const organization of organizations) labels.set(organization.id, organization.name);
        }
        return labels;
    }

    /**
     * 3.2.5: the tokens of the rows of [filter] whose key of [group] is null (the platform's own use: the exams, the
     * calls of the system), by model. What they would cost in credits is said apart: nobody is charged for them.
     */
    async tokensWithoutKey(filter: UsageFilter, group: UsageGroup): Promise<Array<{ provider: string; model: string; inputTokens: number; outputTokens: number }>> {
        await this.ready();
        const rows = await this.filtered(filter)
            .andWhere(`${GROUP_KEY_SQL[group]} IS NULL`)
            .select("entry.provider", "provider")
            .addSelect("entry.model", "model")
            .addSelect("COALESCE(SUM(entry.input_tokens), 0)", "input_tokens")
            .addSelect("COALESCE(SUM(entry.output_tokens), 0)", "output_tokens")
            .groupBy("entry.provider")
            .addGroupBy("entry.model")
            .getRawMany();
        return rows.map(row => ({ provider: String(row.provider), model: String(row.model), inputTokens: Number(row.input_tokens), outputTokens: Number(row.output_tokens) }));
    }

    /** The rows of [filter]; every value goes as a parameter. */
    private filtered(filter: UsageFilter): SelectQueryBuilder<AiUsage> {
        const query = this.getRepository().createQueryBuilder("entry").where("1 = 1");
        if (filter.userId !== null) query.andWhere("entry.user_id = :userId", { userId: filter.userId });
        if (filter.organizationId !== null) query.andWhere("entry.organization_id = :organizationId", { organizationId: filter.organizationId });
        if (filter.from) query.andWhere("entry.created_date >= :from", { from: filter.from });
        if (filter.to) query.andWhere("entry.created_date < :to", { to: filter.to });
        return query;
    }

    private withSums(query: SelectQueryBuilder<AiUsage>): SelectQueryBuilder<AiUsage> {
        return query
            .select("COUNT(*)", "calls")
            .addSelect("SUM(CASE WHEN entry.status = 'error' THEN 1 ELSE 0 END)", "errors")
            .addSelect("COALESCE(SUM(entry.input_tokens), 0)", "input_tokens")
            .addSelect("COALESCE(SUM(entry.output_tokens), 0)", "output_tokens")
            .addSelect("COALESCE(SUM(entry.total_tokens), 0)", "total_tokens")
            .addSelect("COALESCE(SUM(entry.credits), 0)", "credits")
            .addSelect("COALESCE(SUM(entry.cost_usd), 0)", "cost_usd")
            .addSelect("COALESCE(AVG(CASE WHEN entry.status <> 'error' THEN entry.latency_ms END), 0)", "average_ms");
    }
}

/** The sums of one raw row (the driver answers text for SUM and DECIMAL). */
function totalsOf(row: Record<string, unknown> | undefined): UsageTotals {
    return {
        calls: Number(row?.calls ?? 0),
        errors: Number(row?.errors ?? 0),
        inputTokens: Number(row?.input_tokens ?? 0),
        outputTokens: Number(row?.output_tokens ?? 0),
        totalTokens: Number(row?.total_tokens ?? 0),
        credits: Number(row?.credits ?? 0),
        costUsd: Number(row?.cost_usd ?? 0),
        averageMs: Math.round(Number(row?.average_ms ?? 0)),
    };
}
