import GenericRepository from "tenshi/generics/Repository/GenericRepository";
import { Upload, UploadStatus } from "tenshi/entity/Upload";

/**
 * The rows of uploads. In multi-tenant mode every read keeps to the organization of the request
 * (GenericRepository.tenantWhere); the jobs run inside withoutTenant and see every organization.
 */
export class UploadRepository extends GenericRepository {

    constructor() {
        super(Upload);
    }

    /** The upload with the tus id [uploadId] (the last part of its address), or null. */
    async findByUploadId(uploadId: string): Promise<Upload | null> {
        const manager = await this.getEntityManager();
        return manager.findOne(Upload, { where: { upload_id: uploadId, is_deleted: false as any, ...this.tenantWhere() } });
    }

    /** One upload by its id, or null. */
    async findOneById(id: number): Promise<Upload | null> {
        const manager = await this.getEntityManager();
        return manager.findOne(Upload, { where: { id, is_deleted: false as any, ...this.tenantWhere() } });
    }

    /** 3.1.17: one upload by its row id (a number) or by the id tus gave it (a string), or null. */
    async findByRef(ref: number | string): Promise<Upload | null> {
        return typeof ref === "number" ? this.findOneById(ref) : this.findByUploadId(ref);
    }

    /** A page of uploads, the newest first. [userId] null = the uploads of every user (scope "all"). */
    async list(userId: string | null, status: UploadStatus | null, page: number, size: number): Promise<{ rows: Upload[]; total: number }> {
        const manager = await this.getEntityManager();
        const where: Record<string, unknown> = { is_deleted: false, ...this.tenantWhere() };
        if (userId !== null) where.user_id = userId;
        if (status !== null) where.status = status;
        const [rows, total] = await manager.findAndCount(Upload, {
            where: where as any, order: { id: "DESC" }, skip: (page - 1) * size, take: size,
        });
        return { rows, total };
    }

    /** Writes the fields of an upload that changed. */
    async patch(id: number, fields: Partial<Upload>): Promise<void> {
        const manager = await this.getEntityManager();
        await manager.update(Upload, { id }, fields as any);
    }

    /**
     * A part arrived: the bytes received only grow (two answers that finish out of order never move them back) and the expiry slides.
     * Only an active upload changes.
     */
    async advance(id: number, offset: number, expiresAt: Date): Promise<void> {
        const manager = await this.getEntityManager();
        await manager.query("UPDATE uploads SET bytes_received = GREATEST(bytes_received, ?), expires_at = ? WHERE id = ? AND status = 'active'", [Math.floor(offset), expiresAt, id]);
    }

    /** The unfinished uploads whose time is over (the cleanup job; every organization). */
    async findOverdue(now: Date, limit: number): Promise<Upload[]> {
        const manager = await this.getEntityManager();
        return manager.createQueryBuilder(Upload, "u")
            .where("u.status IN (:...states)", { states: ["active", "paused"] })
            .andWhere("u.expires_at < :now", { now })
            .andWhere("u.is_deleted = 0")
            .orderBy("u.id", "ASC")
            .limit(limit)
            .getMany();
    }
}
