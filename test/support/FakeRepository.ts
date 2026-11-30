import { FindManyOptions } from 'typeorm';
import IGenericRepository from '@TenshiJS/generics/Repository/IGenericRepository';

/**
 * An in-memory repository with the same scoped-mutation contract as GenericRepository
 * (only the `where` of the options is used; null when the row is not in the scope).
 * Only plain equality conditions are supported.
 */
export class FakeRepository implements IGenericRepository {
    public rows: any[] = [];
    public calls: Array<{ method: string; args: any[] }> = [];
    private nextId = 1;

    constructor(rows: any[] = []) {
        const numericIds = rows.map(row => Number(row.id)).filter(Number.isFinite);
        this.nextId = (numericIds.length ? Math.max(...numericIds) : 0) + 1;
        rows.forEach(row => this.rows.push({ is_deleted: false, ...row, id: row.id ?? this.nextId++ }));
    }

    private matches(row: any, where: any): boolean {
        if (!where) return true;
        if (Array.isArray(where)) return where.some(branch => this.matches(row, branch));
        return Object.entries(where).every(([key, value]) => {
            if (key === 'is_deleted') return Boolean(row.is_deleted) === Boolean(value);
            return String(row[key]) === String(value);
        });
    }

    private scoped(id: any, options: FindManyOptions | null | undefined, onlyNotDeleted: boolean): any | null {
        return this.rows.find(row => String(row.id) === String(id)
            && (!onlyNotDeleted || !row.is_deleted)
            && this.matches(row, options?.where)) ?? null;
    }

    async add(entity: any) { this.calls.push({ method: 'add', args: [entity] }); const row = { is_deleted: false, ...entity, id: this.nextId++ }; this.rows.push(row); return row; }
    async update(id: any, data: any, hasLogicalDeleted: boolean, options?: FindManyOptions | null) {
        this.calls.push({ method: 'update', args: [id, data, hasLogicalDeleted, options] });
        const row = this.scoped(id, options, hasLogicalDeleted);
        if (!row) return null;
        Object.entries(data ?? {}).forEach(([k, v]) => { if (v !== undefined && k !== 'id') row[k] = v; });
        return row;
    }
    async remove(id: any, options?: FindManyOptions | null) {
        this.calls.push({ method: 'remove', args: [id, options] });
        const row = this.scoped(id, options, false);
        if (!row) return null;
        this.rows = this.rows.filter(r => r !== row);
        return row;
    }
    async removeByOptions(options: FindManyOptions | null) { this.calls.push({ method: 'removeByOptions', args: [options] }); return null; }
    async logicalRemove(id: any, options?: FindManyOptions | null) {
        this.calls.push({ method: 'logicalRemove', args: [id, options] });
        const row = this.scoped(id, options, true);
        if (!row) return null;
        row.is_deleted = true;
        return row;
    }
    async findByOptions(_d: boolean, _all: boolean, options: FindManyOptions | null) { return this.rows.filter(r => this.matches(r, options?.where)); }
    async findById(id: any, hasLogicalDeleted: boolean, options?: FindManyOptions | null) { return this.scoped(id, options, hasLogicalDeleted); }
    async findByCode(code: string, hasLogicalDeleted: boolean, options?: FindManyOptions | null) {
        return this.rows.find(r => r.code === code && (!hasLogicalDeleted || !r.is_deleted) && this.matches(r, options?.where)) ?? null;
    }
    async findAll(hasLogicalDeleted: boolean, options: FindManyOptions | null, page: number, size: number) {
        this.calls.push({ method: 'findAll', args: [hasLogicalDeleted, options, page, size] });
        return this.rows.filter(r => (!hasLogicalDeleted || !r.is_deleted) && this.matches(r, options?.where)).slice((page - 1) * size, page * size);
    }
    async count(hasLogicalDeleted: boolean, options: FindManyOptions | null, page: number, size: number) {
        const total = this.rows.filter(r => (!hasLogicalDeleted || !r.is_deleted) && this.matches(r, options?.where)).length;
        return { total, page, size, total_pages: Math.ceil(total / size) };
    }
    createQueryBuilder(): any { throw new Error('not supported in the fake repository'); }
}

/** A minimal adapter (DTO) for the generic controller tests. */
export class PlainAdapter {
    constructor(private readonly req: any) {}
    entityFromPostBody() { return { code: this.req.body.code, name: this.req.body.name, user_id: this.req.body.user_id }; }
    entityFromPutBody() { return { name: this.req.body.name }; }
    entityToResponse(entity: any) { return { id: entity.id, code: entity.code, name: entity.name, user_id: entity.user_id }; }
    entitiesToResponse(entities: any[] | null) { return (entities ?? []).map(e => this.entityToResponse(e)); }
}
