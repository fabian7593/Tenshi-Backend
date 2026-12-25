import { config } from "@TenshiJS/index";
import { EntityManager, LessThan, MoreThanOrEqual, Not } from "typeorm";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { RuleError } from "@TenshiJS/errors/RuleError";
import { eventBus } from "@TenshiJS/events/EventBus";
import type { EventContext } from "@TenshiJS/events/TenshiEvents";
import { ListQuery, applyListQuery } from "@TenshiJS/generics/ListQuery";
import { Lead } from "@TenshiJS/entity/Lead";
import { LeadChange, LeadInput } from "@TenshiJS/builtin/leads/validations/LeadValidations";
import { tellNewLead } from "@TenshiJS/builtin/leads/services/LeadNotices";

/*
    The contacts of the landing page. The form is public, so what it answers never tells whether an email was already there, and an
    email that is already waiting adds nothing.
*/

export class LeadRuleError extends RuleError<"not_found"> {}

/** The requests of a demo one email may have waiting: somebody who asks again adds something, a robot does not fill the list. */
const WAITING_DEMOS_PER_EMAIL = 3;
const DAY_MS = 86_400_000;

export class LeadService {

    private async manager(): Promise<EntityManager> {
        return (await Database.getInstance()).manager;
    }

    /** Keeps what somebody left on the landing page. Returns the new contact, or null when that email is already waiting. */
    async receive(input: LeadInput, context: EventContext): Promise<Lead | null> {
        const manager = await this.manager();
        const demo = input.kind === "demo";
        const waiting = await manager.count(Lead, { where: { email: input.email, kind: input.kind, ...(demo ? { status: "new" as const } : {}) } });
        if (waiting >= (demo ? WAITING_DEMOS_PER_EMAIL : 1)) return null;
        const now = new Date();
        const lead = await manager.save(Lead, manager.create(Lead, { ...input, status: "new", notes: null, created_date: now, updated_date: now }));
        await eventBus.publish("lead.created", { leadId: lead.id, kind: lead.kind, context });
        // The team hears about every demo; about a waiting list, which may grow by thousands, once a day
        const today = demo ? 0 : await manager.count(Lead, { where: { kind: lead.kind, id: Not(lead.id), created_date: MoreThanOrEqual(new Date(now.getTime() - DAY_MS)) } });
        if (today === 0) await tellNewLead(lead.kind);
        return lead;
    }

    async page(list: ListQuery, page: number, size: number): Promise<{ rows: Lead[]; total: number }> {
        const query = applyListQuery((await this.manager()).createQueryBuilder(Lead, "lead"), "lead", list);
        const [rows, total] = await query.skip((page - 1) * size).take(size).getManyAndCount();
        return { rows, total };
    }

    /** Changes where the contact is or its notes. [changed]: the names of the fields that are different now. */
    async change(id: number, change: LeadChange): Promise<{ lead: Lead; changed: string[] }> {
        const manager = await this.manager();
        const before = await this.find(manager, id);
        const changed = (Object.keys(change) as Array<keyof LeadChange>).filter(field => change[field] !== before[field]);
        if (changed.length === 0) return { lead: before, changed };
        return { lead: await manager.save(Lead, { ...before, ...change, updated_date: new Date() }), changed };
    }

    /** Removes the contact for good: nothing of the person stays. */
    async remove(id: number): Promise<void> {
        const manager = await this.manager();
        await this.find(manager, id);
        await manager.delete(Lead, { id });
    }

    /** The daily job tenshi:purge-leads: the contacts older than LEADS.KEEP_DAYS go (0: they stay). */
    async purge(now: Date = new Date()): Promise<number> {
        const days = config.LEADS.KEEP_DAYS;
        if (!(days > 0)) return 0;
        const result = await (await this.manager()).delete(Lead, { created_date: LessThan(new Date(now.getTime() - days * DAY_MS)) });
        return Number(result.affected ?? 0);
    }

    private async find(manager: EntityManager, id: number): Promise<Lead> {
        const lead = await manager.findOne(Lead, { where: { id } });
        if (lead === null) throw new LeadRuleError("not_found", "There is no contact with this id");
        return lead;
    }
}
