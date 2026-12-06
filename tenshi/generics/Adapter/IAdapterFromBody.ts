import type { ListQuery } from "tenshi/generics/ListQuery";

/*
    Every Entity need to create your own Adapter
    This is not about the desing pattern adapter, it is like the adapter of body json to entity
    This adapters implements this interface, to have the generic methods for adapt.
*/
interface IAdapterFromBody {
    //this is a body with form data, not with json body into request
    //we use it on the documents modules (see the example on POSTMAN)
    entityFromPostBodyWithParams?(body: any): any;
    //this is for a normal json body
    entityFromPostBody(): any;
    entityFromPutBody(): any;
    entityToResponse(entity: any): any;
    entitiesToResponse(entities: any[] | null): any;
    entityFromObject?(obj: any, isCreating: boolean): any;
    /**
     * Optional, only for GET get_all: adds to the rows of ONE page the numbers that need other tables (counts, sums), read with
     * grouped queries for the whole page (never one query per row). [rows] are the answers of entitiesToResponse, in the same order.
     */
    enrichPage?(rows: any[], entities: any[]): Promise<any[]>;
    /**
     * Optional, only for GET get_all: changes the filters the request asked before the query runs, for a value the
     * answer works out instead of reading a column (an invitation is "expired" when its date passed, while its column
     * still says "pending"). Returns the list to use; its columns must be columns of the entity.
     */
    adjustListQuery?(list: ListQuery, now: Date): ListQuery;
}

export default IAdapterFromBody;