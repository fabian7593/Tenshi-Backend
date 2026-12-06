import { Organization } from "@TenshiJS/entity/Organization";
import { Request, IAdapterFromBody } from "@TenshiJS/modules/index";
import { organizationNumbers } from "@TenshiJS/builtin/organization/utils/OrganizationCounts";

/**
 * The body of the routes of Organization as an entity, and the entity as the answer (made with the
 * generator of automation/, then limited by hand: the body only names the organization; its id,
 * state and owner are set by the server).
 */
export default class OrganizationDTO implements IAdapterFromBody {
    req: Request;

    constructor(req: Request) {
        this.req = req;
    }

    private buildEntity(source: any): Organization {
        const entity = new Organization();
        source = source ?? {};
        entity.name = typeof source.name === "string" ? source.name.trim() : source.name;
        return entity;
    }

    // POST
    entityFromPostBody(): Organization {
        return this.buildEntity(this.req.body);
    }

    // PUT
    entityFromPutBody(): Organization {
        return this.buildEntity(this.req.body);
    }

    // GET
    entityToResponse(entity: Organization): any {
        return {
            id: entity.id,
            name: entity.name,
            status: entity.status,
            created_by: entity.created_by,
            closed_date: entity.closed_date,
            // B7: the last paid day when the closing is scheduled (null: none)
            closing_at: entity.closing_at ?? null,
            // The platform console: when and why the platform suspended it (null: it is not suspended)
            suspended_at: entity.suspended_at ?? null,
            suspended_reason: entity.suspended_reason ?? null,
            created_date: entity.created_date,
            updated_date: entity.updated_date,
        };
    }

    /** B5: members, plan, subscription state and credit balance of the organizations of the page (grouped queries) */
    async enrichPage(rows: any[], entities: Organization[]): Promise<any[]> {
        const numbers = await organizationNumbers(entities.map(entity => entity.id));
        return rows.map((row, index) => ({ ...row, ...(numbers.get(entities[index].id) ?? {}) }));
    }

    entitiesToResponse(entities: Organization[] | null): any[] {
        if (!entities) return [];
        return entities.map(entity => this.entityToResponse(entity));
    }
}
