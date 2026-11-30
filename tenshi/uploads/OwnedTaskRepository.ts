import { EntityTarget } from "typeorm";
import GenericRepository from "tenshi/generics/Repository/GenericRepository";

/**
 * The rows of a table of tasks of one owner (data_imports, text_extractions): created by a user,
 * followed by it, and run later by a job. In multi-tenant mode a request sees only its organization
 * (tenantWhere); the job reads the row by id with findForJob and runs inside the organization of the row.
 */
export class OwnedTaskRepository<Row extends { id: number }> extends GenericRepository {

    constructor(private readonly entity: EntityTarget<any>) {
        super(entity);
    }

    async create(fields: Partial<Row>): Promise<Row> {
        const manager = await this.getEntityManager();
        return manager.save(this.entity, manager.create(this.entity, fields as any)) as Promise<Row>;
    }

    /** A row the request may see: of its organization, and of its user unless [userId] is null (scope "all"). */
    async findVisible(id: number, userId: string | null): Promise<Row | null> {
        const manager = await this.getEntityManager();
        const where: Record<string, unknown> = { id, is_deleted: false, ...this.tenantWhere() };
        if (userId !== null) where.user_id = userId;
        return manager.findOne(this.entity, { where: where as any }) as Promise<Row | null>;
    }

    /** A page of rows, the newest first (see findVisible for [userId]). */
    async list(userId: string | null, page: number, size: number): Promise<{ rows: Row[]; total: number }> {
        const manager = await this.getEntityManager();
        const where: Record<string, unknown> = { is_deleted: false, ...this.tenantWhere() };
        if (userId !== null) where.user_id = userId;
        const [rows, total] = await manager.findAndCount(this.entity, { where: where as any, order: { id: "DESC" } as any, skip: (page - 1) * size, take: size });
        return { rows: rows as Row[], total };
    }

    /** The row for a job: no filter of the request (the job has none). */
    async findForJob(id: number): Promise<Row | null> {
        const manager = await this.getEntityManager();
        return manager.findOne(this.entity, { where: { id, is_deleted: false } as any }) as Promise<Row | null>;
    }

    async patch(id: number, fields: Partial<Row>): Promise<void> {
        const manager = await this.getEntityManager();
        await manager.update(this.entity, { id }, fields as any);
    }
}

