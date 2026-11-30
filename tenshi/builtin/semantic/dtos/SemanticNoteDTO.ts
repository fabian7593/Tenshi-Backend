/*
    DTO of the sample semantic module: reads a note from the body of a request.
*/
import { Request, IAdapterFromBody } from "@TenshiJS/modules/index";
import { SemanticNote } from "@TenshiJS/entity/SemanticNote";

export default class SemanticNoteDTO implements IAdapterFromBody {
    req: Request;

    constructor(req: Request) {
        this.req = req;
    }

    //POST: only these fields (the owner comes from the token)
    entityFromPostBody(): SemanticNote {
        const entity = new SemanticNote();
        entity.title = this.req.body?.title;
        entity.content = this.req.body?.content;
        entity.embedding = this.req.body?.embedding;
        return entity;
    }

    //PUT
    entityFromPutBody(): SemanticNote {
        const entity = new SemanticNote();
        entity.title = this.req.body?.title;
        entity.content = this.req.body?.content;
        return entity;
    }

    // The embedding is never answered (it is big and only the server needs it)
    entityToResponse(entity: SemanticNote): any {
        return {
            id: entity.id,
            title: entity.title,
            content: entity.content,
            user_id: entity.user_id,
            created_date: entity.created_date,
        };
    }

    entitiesToResponse(entities: SemanticNote[] | null): any {
        return (entities ?? []).map(entity => this.entityToResponse(entity));
    }
}
