import { In, SelectQueryBuilder } from "typeorm";
import GenericRepository from "@TenshiJS/generics/Repository/GenericRepository";
import { AiFeedback } from "@TenshiJS/ai/entities/AiFeedback";

/*
    3.1.10: reads and writes ai_feedback, what people said of the answers of the AI (useful or not, why, a comment).
    One row per person and answer: saying it again changes it. The summaries count the useful and the not useful
    answers by day, reason, level, model or version of the prompt, inside the same filter as the usage (a person,
    an organization or everything, and a period).
*/

/** The groups of a summary of the feedback. */
export const FEEDBACK_GROUPS = ["day", "reason", "tier", "model", "prompt"] as const;
export type FeedbackGroup = typeof FEEDBACK_GROUPS[number];

/** The SQL of the key of each group: a fixed list, the text of a request never reaches the query. */
const GROUP_KEY_SQL: Record<FeedbackGroup, string> = {
    day: "DATE_FORMAT(feedback.created_date, '%Y-%m-%d')",
    // A useful answer has no reason: its key is null
    reason: "feedback.reason",
    tier: "COALESCE(feedback.tier, '')",
    model: "CONCAT(feedback.provider, '/', feedback.model)",
    // "ai.chat@3": the key and the version of the prompt (null when the answer used none of the registry)
    prompt: "CONCAT(feedback.prompt_key, '@', feedback.prompt_version)",
};

/** Which rows a read covers. A null field does not filter. [from] is inclusive and [to] exclusive. */
export interface FeedbackFilter {
    userId: string | null;
    organizationId: string | null;
    from?: Date | null;
    to?: Date | null;
    /** Only the answers of this prompt (all its versions) */
    promptKey?: string | null;
    /** Only the useful (true) or the not useful (false) */
    useful?: boolean | null;
    reason?: string | null;
}

/** The counts of a set of feedback. */
export interface FeedbackTotals {
    total: number;
    useful: number;
    notUseful: number;
}

export interface FeedbackSummaryRow extends FeedbackTotals {
    key: string | null;
}

/** The most groups one summary answers. */
export const FEEDBACK_SUMMARY_MAX_ROWS = 500;

/** What wrote an answer, copied into its feedback. */
export interface AnswerOrigin {
    provider: string | null;
    model: string | null;
    tier: string | null;
    prompt_key: string | null;
    prompt_version: number | null;
}

export class FeedbackRepository extends GenericRepository {
    constructor() {
        super(AiFeedback);
    }

    /** Saves what [userId] says of the answer [messageId] (a new row, or the one it had changed). */
    async put(input: { messageId: number; conversationId: string; userId: string; organizationId: string | null; useful: boolean;
                       reason: string | null; comment: string | null; origin: AnswerOrigin }): Promise<AiFeedback> {
        await this.ready();
        const repository = this.getRepository();
        const existing = await repository.findOne({ where: { message_id: input.messageId, user_id: input.userId } });
        const row = Object.assign(existing ?? new AiFeedback(), {
            message_id: input.messageId,
            conversation_id: input.conversationId,
            user_id: input.userId,
            organization_id: input.organizationId,
            useful: input.useful,
            reason: input.reason,
            comment: input.comment,
            ...input.origin,
        });
        await repository.save(row);
        return (await repository.findOne({ where: { id: row.id } })) ?? row;
    }

    /** Takes back what [userId] said of [messageId]; false when there was nothing. */
    async take(messageId: number, userId: string): Promise<boolean> {
        await this.ready();
        const result = await this.getRepository().delete({ message_id: messageId, user_id: userId });
        return (result.affected ?? 0) > 0;
    }

    /** What [userId] said of each of [messageIds] (by message id). */
    async ofMessages(userId: string, messageIds: number[]): Promise<Map<number, AiFeedback>> {
        const found = new Map<number, AiFeedback>();
        if (messageIds.length === 0) return found;
        await this.ready();
        const rows = await this.getRepository().find({ where: { user_id: userId, message_id: In(messageIds) } });
        for (const row of rows) found.set(Number(row.message_id), row);
        return found;
    }

    async totals(filter: FeedbackFilter): Promise<FeedbackTotals> {
        await this.ready();
        return totalsOf(await this.withCounts(this.filtered(filter)).getRawOne());
    }

    /** The counts of the rows of [filter] for each key of [group]: the days in order, the rest the most voted first. */
    async summary(filter: FeedbackFilter, group: FeedbackGroup): Promise<FeedbackSummaryRow[]> {
        await this.ready();
        const keySql = GROUP_KEY_SQL[group];
        const query = this.withCounts(this.filtered(filter)).addSelect(keySql, "group_key").groupBy(keySql).limit(FEEDBACK_SUMMARY_MAX_ROWS);
        if (group === "day") {
            query.orderBy("group_key", "ASC");
        } else {
            query.orderBy("total", "DESC").addOrderBy("group_key", "ASC");
        }
        const rows = await query.getRawMany();
        return rows.map(row => ({ key: row.group_key === null || row.group_key === undefined ? null : String(row.group_key), ...totalsOf(row) }));
    }

    /** A page of rows of [filter], the newest first. */
    async page(filter: FeedbackFilter, page: number, size: number): Promise<{ rows: AiFeedback[]; total: number }> {
        await this.ready();
        const [rows, total] = await this.filtered(filter).orderBy("feedback.id", "DESC").skip((page - 1) * size).take(size).getManyAndCount();
        return { rows, total };
    }

    private filtered(filter: FeedbackFilter): SelectQueryBuilder<AiFeedback> {
        const query = this.getRepository().createQueryBuilder("feedback").where("1 = 1");
        if (filter.userId !== null) query.andWhere("feedback.user_id = :userId", { userId: filter.userId });
        if (filter.organizationId !== null) query.andWhere("feedback.organization_id = :organizationId", { organizationId: filter.organizationId });
        if (filter.from) query.andWhere("feedback.created_date >= :from", { from: filter.from });
        if (filter.to) query.andWhere("feedback.created_date < :to", { to: filter.to });
        if (filter.promptKey) query.andWhere("feedback.prompt_key = :promptKey", { promptKey: filter.promptKey });
        if (filter.useful !== undefined && filter.useful !== null) query.andWhere("feedback.useful = :useful", { useful: filter.useful ? 1 : 0 });
        if (filter.reason) query.andWhere("feedback.reason = :reason", { reason: filter.reason });
        return query;
    }

    private withCounts(query: SelectQueryBuilder<AiFeedback>): SelectQueryBuilder<AiFeedback> {
        return query
            .select("COUNT(*)", "total")
            .addSelect("COALESCE(SUM(CASE WHEN feedback.useful = 1 THEN 1 ELSE 0 END), 0)", "useful");
    }
}

/** The counts of one raw row (the driver answers text for COUNT and SUM). */
function totalsOf(row: Record<string, unknown> | undefined): FeedbackTotals {
    const total = Number(row?.total ?? 0);
    const useful = Number(row?.useful ?? 0);
    return { total, useful, notUseful: total - useful };
}
