/*
    The contract of a service: runs the work of a route inside the generic checks and answers.
*/
import JWTObject from "tenshi/objects/JWTObject";
import RequestHandler from "tenshi/generics/RequestHandler/RequestHandler";
import HttpAction from "tenshi/helpers/HttpAction";
import IGenericRepository from "tenshi/generics/Repository/IGenericRepository";
import { EntityManager } from "typeorm";

interface IGenericService {
    
    insertService(reqHandler: RequestHandler, executeInsertFunction: (jwtData : JWTObject | null, httpExec: HttpAction, body: any) => any): Promise<any>;
    updateService(reqHandler: RequestHandler, executeUpdateFunction: (jwtData : JWTObject, httpExec: HttpAction, id: number | string | null) => any): Promise<any>;
    deleteService(reqHandler: RequestHandler, executeDeleteFunction: (jwtData : JWTObject, httpExec: HttpAction, id: number | string) => any): Promise<any>;
    getByIdService(reqHandler: RequestHandler, executeGetByIdFunction: (jwtData : JWTObject, httpExec: HttpAction, id: number | string) => any): Promise<any>;
    getByCodeService(reqHandler: RequestHandler, executeGetByCodeFunction: (jwtData : JWTObject, httpExec: HttpAction, code: string) => any): Promise<any>;
    getAllService(reqHandler: RequestHandler, executeGetAllFunction: (jwtData : JWTObject, httpExec: HttpAction, page: number, size: number) => any): Promise<any>;
    setControllerName(controllerName: string):void;
    setRepositoryServiceValidation(repository: IGenericRepository): void;

    insertMultipleService(
            reqHandler: RequestHandler,
                executeInsertFunction: (jwtData: JWTObject | null, httpExec: HttpAction, item: any) => Promise<any>
        ): Promise<any>;

    updateMultipleService(
        reqHandler: RequestHandler,
            executeUpdateFunction: (jwtData: JWTObject, httpExec: HttpAction, id: number | string, item: any) => Promise<any>
        ): Promise<any>;

    updateMultipleByIdsService(reqHandler: RequestHandler, 
        executeUpdateFunction: (jwtData: JWTObject | null, httpExec: HttpAction,  id: number | string, items: any) => Promise<any>
    ): Promise<any>;

    deleteMultipleService(
        reqHandler: RequestHandler,
            executeDeleteFunction: (jwtData: JWTObject | null, httpExec: HttpAction, id: number|string) => Promise<any>
        ): Promise<any>;

    // Optional (GenericService has them): the events of the changes, used by the audit.
    // A custom service without them still works; its changes are simply not published.
    setEntityName?(entityName: string): void;
    notifyCreated?(reqHandler: RequestHandler, entity: any): Promise<void>;
    notifyUpdated?(reqHandler: RequestHandler, id: number | string | null, before: any, after: any): Promise<void>;
    notifyDeleted?(reqHandler: RequestHandler, entity: any, logical: boolean): Promise<void>;
    noteSavedRows?(reqHandler: RequestHandler, rows: number): void;
    noteDeletedRow?(reqHandler: RequestHandler, entity: any): void;
    /** Optional: runs work in one database transaction (see GenericService.transaction). */
    transaction?<T>(work: (manager: EntityManager, repository: IGenericRepository) => Promise<T>,
                    outerManager?: EntityManager | null): Promise<T>;
}

export default IGenericService;