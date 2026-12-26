import { FieldError, fieldError } from "tenshi/errors/FieldErrors";
import HttpAction from 'tenshi/helpers/HttpAction';
import { RequestHandler } from 'tenshi/generics/index';
import JWTObject from 'tenshi/objects/JWTObject';
import Validations from 'tenshi/helpers/Validations';
import GenericValidation from 'tenshi/generics/Validation/GenericValidation';
import ConfigManager from 'tenshi/config/ConfigManager';
import { ConstFunctions, ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from 'tenshi/consts/Const';
import IGenericService from 'tenshi/generics/Services/IGenericService';
import IGenericRepository from 'tenshi/generics/Repository/IGenericRepository';
import { getMessage } from 'tenshi/utils/jsonUtils';
import { insertLogBackend } from 'tenshi/utils/logsUtils';
import { maskSecretsForLog } from 'tenshi/utils/httpUtils';
import { EntityManager } from 'typeorm';
import { eventBus } from 'tenshi/events/EventBus';
import { eventContextOf } from 'tenshi/events/EventContext';
import { createdChanges, updatedChanges } from 'tenshi/events/EntityChanges';
import { withTransaction } from 'tenshi/persistance/Transaction';
import { FieldValueError } from 'tenshi/entity/FieldValues';

/**
 * An error a bulk callback throws on purpose, with a message that can be shown to the client
 * (a key of messages.json or a plain text). Any other error is reported to the client with a
 * generic message and its details go only to the server log.
 */
export class ClientVisibleError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ClientVisibleError';
    }
}

export default  class GenericService extends GenericValidation implements IGenericService {

    private controllerName : string = "";

    constructor(){
        super();
    }

    setRepositoryServiceValidation(repository: IGenericRepository){
        this.setRepository(repository);
    }

     /**
     * Sets the name of the controller associated with this service.
     * This value is required for the service to work properly.
     * @param {string} controllerName - The name of the controller.
     */
    setControllerName(controllerName: string){
        this.controllerName = controllerName;
    }

    /**
     * Returns the name of the controller associated with this service.
     * This value is set by the constructor of the controller.
     * @returns {string} The name of the controller.
     */

    protected getControllerName():string{
        return this.controllerName;
    }

    /** The class name of the entity of the controller ("UnitDynamicCentral"), for the events. */
    private entityName : string = "";

    /** Set by GenericController: the entity name the events and the audit show. */
    setEntityName(entityName: string){
        this.entityName = entityName;
    }

    //*************************************** */
    //   Events of the changes (and the audit)
    //*************************************** */
    /*
        After a create, update or delete succeeds, the controller calls one of these methods. Each one
        publishes an event (entity.created / entity.updated / entity.deleted) with what changed
        (sensitive fields as "***") and who did it; the audit module listens and writes audit_logs.
        They never throw: a failing subscriber is logged and the request goes on.
    */

    /** Publishes entity.created for [entity]. */
    async notifyCreated(reqHandler: RequestHandler, entity: any): Promise<void> {
        await eventBus.publish("entity.created", {
            entity: this.entityName || this.controllerName,
            id: entity?.id ?? null,
            changes: createdChanges(entity),
            context: eventContextOf(reqHandler.getResponse()),
        });
    }

    /** Publishes entity.updated with the fields that changed between [before] and [after]. */
    async notifyUpdated(reqHandler: RequestHandler, id: number | string | null, before: any, after: any): Promise<void> {
        await eventBus.publish("entity.updated", {
            entity: this.entityName || this.controllerName,
            id: after?.id ?? id ?? null,
            changes: before === null || before === undefined ? createdChanges(after) as any : updatedChanges(before, after),
            context: eventContextOf(reqHandler.getResponse()),
        });
    }

    /** Publishes entity.deleted ([logical] = marked as deleted, the row is still there). */
    async notifyDeleted(reqHandler: RequestHandler, entity: any, logical: boolean): Promise<void> {
        await eventBus.publish("entity.deleted", {
            entity: this.entityName || this.controllerName,
            id: entity?.id ?? null,
            logical,
            context: eventContextOf(reqHandler.getResponse()),
        });
    }

    //*************************************** */
    //   The limits of the plan (spendQuota and returnQuota: tenshi/billing/RouteQuota.ts)
    //*************************************** */

    /** The route saved [rows] rows: only they count against the limit of spendQuota. */
    noteSavedRows(reqHandler: RequestHandler, rows: number): void {
        if ((reqHandler.getSpentQuota?.() ?? null) === null) return;
        const locals = reqHandler.getResponse().locals;
        locals.routeRows = { ...locals.routeRows, saved: rows };
    }

    /** The route deleted [entity]: its place goes back to the limit of returnQuota. */
    noteDeletedRow(reqHandler: RequestHandler, entity: any): void {
        if ((reqHandler.getReturnedQuota?.() ?? null) === null) return;
        const locals = reqHandler.getResponse().locals;
        const deleted: Map<unknown, any> = locals.routeRows?.deleted ?? new Map();
        locals.routeRows = { ...locals.routeRows, deleted: deleted.set(entity?.id, entity) };
    }

    //*************************************** */
    //   Transactions
    //*************************************** */

    /**
     * Runs [work] in one database transaction (see tenshi/persistance/Transaction.ts). [work] gets
     * the EntityManager of the transaction and the repository of this service bound to it:
     *
     *     await this.getService().transaction(async (manager, repository) => {
     *         const order = await repository.add(newOrder);
     *         await lineRepository.withManager(manager).add({ order_id: order.id, ... });
     *     });
     *
     * When [work] throws, every write made through them is rolled back.
     */
    async transaction<T>(work: (manager: EntityManager, repository: IGenericRepository) => Promise<T>,
                         outerManager: EntityManager | null = null): Promise<T> {
        return withTransaction(async (manager) => {
            const repository = this.getValidationRepository();
            const bound = typeof repository?.withManager === 'function' ? repository.withManager(manager) : repository;
            return work(manager, bound);
        }, { manager: outerManager });
    }

    /**
     * The text of a per-item error of the bulk services: our own messages as they are,
     * anything else (database, runtime) as a generic message, with the details in the log.
     */
    protected async itemErrorMessage(error: any, reqHandler: RequestHandler): Promise<string> {
        if (error instanceof ClientVisibleError) {
            return getMessage(error.message);
        }
        // A value the field does not accept is a mistake of who sent it: it is told which field, and it is not an error of the server
        if (error instanceof FieldValueError) return error.message;
        await insertLogBackend(reqHandler.getMethod(), this.controllerName,
                               maskSecretsForLog(String(error?.message ?? error)), 500,
                               ConstStatusJson.ERROR, null, getMessage(ConstMessagesJson.ITEM_ERROR));
        return getMessage(ConstMessagesJson.ITEM_ERROR);
    }

    /**
     * This function is used to insert a new entity into the database.
     * It performs the following steps:
     * 1. Validates the role of the user (a route that validates roles is refused without JWT).
     * 2. Validates the required fields of the entity.
     * 3. Validates the regex of the entity.
     * 4. Executes (and waits for) the function provided as a parameter.
     * 5. Returns a general error response if anything throws (never an unhandled rejection).
     *
     * @param {RequestHandler} reqHandler - The request handler object.
     * @param {Function} executeFunction - The function to be executed after validating the role and fields of the entity.
     * @return {Promise<any>} A promise that resolves to true when the function was executed.
     */
    async insertService(reqHandler: RequestHandler, executeInsertFunction: (jwtData : JWTObject | null, httpExec: HttpAction, body: any) => any): Promise<any> {
        // Execute the returns structure
        const httpExec : HttpAction = reqHandler.getResponse().locals.httpExec;

        try{
            let body =
                  reqHandler.getAdapter?.()?.entityFromPostBody?.() ??
                  reqHandler.getRequest?.().body;

            // Validate the role of the user
            const validation : Validations = reqHandler.getResponse().locals.validation;
            const jwtData : JWTObject | null = reqHandler.getResponse().locals.jwtData ?? null;

            if(await this.validateRole(reqHandler, jwtData?.role, ConstFunctions.CREATE, httpExec) !== true){ return; }
            if(jwtData != null){
                body = await this.validateDynamicRoleAccessInsert(reqHandler, jwtData, body);
            }

            // Validate the required fields of the entity
            if(!this.validateRequiredFields(reqHandler, validation)){ return; }
            // Validate the regex of the entity
            if(!this.validateRegex(reqHandler, validation)){ return; }
            if(!(await this.validatePasswordPolicy(reqHandler))){ return; }

            await executeInsertFunction(jwtData, httpExec, body);
            return true;
        }catch(error : any){
            // Return the general error response
            return await httpExec.generalError(error, reqHandler.getMethod(), this.controllerName);
        }
    }

    /**
     * This function is used to update an existing entity in the database.
     * It performs the following steps:
     * 1. Validates the role of the user.
     * 2. Validates the required fields, when the route gives them (setRequiredFiles with requiredOnEdit), and the regex of the entity.
     * 3. Validates the dynamic (owner) role access and adds the owner scope to the filters,
     *    so the repository can only update rows of the user.
     * 4. Executes (and waits for) the function provided as a parameter.
     *
     * @param {RequestHandler} reqHandler - The request handler object.
     * @param {Function} executeUpdateFunction - The function to be executed after validating the role and fields of the entity.
     * @return {Promise<any>} A promise that resolves when the function was executed.
     */
    async updateService(reqHandler: RequestHandler,
        executeUpdateFunction: (jwtData : JWTObject, httpExec: HttpAction, id: number | string | null) => any): Promise<any> {
        // Execute the returns structure
        const httpExec : HttpAction = reqHandler.getResponse().locals.httpExec;

        try {
            // Validate the role of the user
            const validation : Validations = reqHandler.getResponse().locals.validation;
            const jwtData : JWTObject = reqHandler.getResponse().locals.jwtData ?? null;

            // Validate the role of the user
            if (await this.validateRole(reqHandler, jwtData?.role, ConstFunctions.UPDATE, httpExec) !== true) {
                return;
            }

            // Validate the required fields, when the route of the edit gives them (requiredOnEdit: what is not sent keeps its value)
            if (!this.validateRequiredFields(reqHandler, validation)) { return; }
            // Validate the regex of the entity
            if (!this.validateRegex(reqHandler, validation)) { return; }
            if (!(await this.validatePasswordPolicy(reqHandler))) { return; }

            if(reqHandler.getRequiredIdFromQuery()){
                // Get the id from the URL params
                const validateId = this.getIdFromQuery(validation, httpExec);
                if(validateId === null){ return; }
                const id = validateId;

                // If you need to validate if the user id of the table
                // should be the user id of the user request (JWT)
                if(jwtData != null && await this.validateDynamicRoleAccess(reqHandler, httpExec, jwtData, id) !== true){ return; }

                await this.applyDynamicRoleScope(reqHandler, jwtData);
                await executeUpdateFunction(jwtData, httpExec, id);
            }else{
                await this.applyDynamicRoleScope(reqHandler, jwtData);
                await executeUpdateFunction(jwtData, httpExec, null);
            }

        } catch (error: any) {
            // Return the general error response
            return await httpExec.generalError(error, reqHandler.getMethod(), this.controllerName);
        }
    }

    /**
     * This function is used to delete an entity from the database.
     * It performs the following steps:
     * 1. Gets the id from the query.
     * 2. Validates the role of the user.
     * 3. Validates the dynamic (owner) role access and adds the owner scope to the filters.
     * 4. Executes (and waits for) the delete action.
     *
     * @param {RequestHandler} reqHandler - The request handler object.
     * @param {Function} executeDeleteFunction - The function to be executed after validating the role and fields of the entity.
     * @return {Promise<any>} A promise that resolves when the function was executed.
     */
    async deleteService(reqHandler: RequestHandler,
        executeDeleteFunction: (jwtData : JWTObject, httpExec: HttpAction, id: number | string) => any): Promise<any> {

        // Get the HTTP action object from the response
        const httpExec : HttpAction = reqHandler.getResponse().locals.httpExec;

        try{
            // Get the validations object from the response
            const validation : Validations = reqHandler.getResponse().locals.validation;
            // Get the JWT object from the response
            const jwtData : JWTObject = reqHandler.getResponse().locals.jwtData ?? null;

            // Validate the role of the user
            if(await this.validateRole(reqHandler, jwtData?.role, ConstFunctions.DELETE, httpExec) !== true){ return; }

            // Get the id from URL params
            const validateId = this.getIdFromQuery(validation, httpExec);
            if(validateId === null){ return; }
            const id = validateId;

            if(jwtData != null){
                // Validate the user id
                if(await this.validateDynamicRoleAccess(reqHandler, httpExec, jwtData, id) !== true){ return; }
            }

            await this.applyDynamicRoleScope(reqHandler, jwtData);
            // Execute the delete action in the database
            await executeDeleteFunction(jwtData, httpExec, id);
        }catch(error : any){
            // Return the general error response
            return await httpExec.generalError(error, reqHandler.getMethod(), this.controllerName);
        }
    }

    async getByIdService(reqHandler: RequestHandler,
        executeGetByIdFunction: (jwtData : JWTObject, httpExec: HttpAction, id: number | string) => any): Promise<any> {
        // Get the HTTP action object from the response
        const httpExec : HttpAction = reqHandler.getResponse().locals.httpExec;

        try{
             // Get the validations object from the response
             const validation : Validations = reqHandler.getResponse().locals.validation;
             // Get the JWT object from the response
             const jwtData : JWTObject = reqHandler.getResponse().locals.jwtData ?? null;

             // Validate the role of the user
             if(await this.validateRole(reqHandler, jwtData?.role, ConstFunctions.GET_BY_ID, httpExec) !== true){ return; }

             // Get the id from URL params
             const validateId = this.getIdFromQuery(validation, httpExec);

             //validate params is not null
             if(validateId === null){ return; }

             const id = validateId;

             if(jwtData != null){
                // Validate the user id
                if(await this.validateDynamicRoleAccess(reqHandler, httpExec, jwtData, id) !== true){ return; }
             }

             // Execute the get by id action in the database
             await executeGetByIdFunction(jwtData, httpExec, id);
        }catch(error : any){
            // Return the general error response
            return await httpExec.generalError(error, reqHandler.getMethod(), this.controllerName);
        }
    }


    /**
     * This function is used to get an entity by its code from the database.
     * It validates the role, the dynamic (owner) access by code, and executes the function.
     *
     * @param {RequestHandler} reqHandler - The request handler object.
     * @param {Function} executeGetByCodeFunction - The function to be executed after validating the role and fields of the entity.
     * @return {Promise<any>} A promise that resolves when the function was executed.
     */
    async getByCodeService(reqHandler: RequestHandler, executeGetByCodeFunction: (jwtData : JWTObject, httpExec: HttpAction, code: string) => any): Promise<any> {

         // Get the HTTP action object from the response
         const httpExec : HttpAction = reqHandler.getResponse().locals.httpExec;

         try{
              // Get the validations object from the response
              const validation : Validations = reqHandler.getResponse().locals.validation;
              // Get the JWT object from the response
              const jwtData : JWTObject = reqHandler.getResponse().locals.jwtData ?? null;

              // Validate the role of the user
              if(await this.validateRole(reqHandler, jwtData?.role, ConstFunctions.GET_BY_ID, httpExec) !== true){ return; }

              // Get the code from URL params
              const validateCode = this.getCodeFromQuery(validation, httpExec);
              if(validateCode === null){ return; }
              const code = validateCode as string;

              if(jwtData != null){
                // Validate the user id
                if(await this.validateDynamicRoleAccess(reqHandler, httpExec, jwtData, code, true) !== true){ return; }
              }

              await executeGetByCodeFunction(jwtData, httpExec, code);

         }catch(error : any){
             // Return the general error response
             return await httpExec.generalError(error, reqHandler.getMethod(), this.controllerName);
         }
    }


    /**
     * This function is used to get all entities from the database.
     * It performs the following steps:
     * 1. Validates the role of the user.
     * 2. Adds the dynamic (owner) scope to the filters.
     * 3. Gets the page and size from the URL query parameters.
     * 4. Executes (and waits for) the get all action.
     *
     * @param {RequestHandler} reqHandler - The request handler object.
     * @param {Function} executeGetAllFunction - The function to be executed after validating the role and getting the page and size.
     * @return {Promise<any>} A promise that resolves when the function was executed.
     */
    async getAllService(reqHandler: RequestHandler, executeGetAllFunction: (jwtData : JWTObject, httpExec: HttpAction, page: number, size: number) => any): Promise<any> {
      const config = ConfigManager.getInstance().getConfig();
      // Get the HTTP action object from the response
      const httpExec: HttpAction = reqHandler.getResponse().locals.httpExec;

      try {
            const jwtData: JWTObject = reqHandler.getResponse().locals.jwtData ?? null;

            // Validate the role of the user
            if (await this.validateRole(reqHandler, jwtData?.role, ConstFunctions.GET_ALL, httpExec) !== true) { return; }

            await this.applyDynamicRoleScope(reqHandler, jwtData);

             // Get the page and size from the URL query parameters
             const requestedPage = parseInt(String(reqHandler.getRequest().query.page ?? ""), 10);
             const requestedSize = parseInt(String(reqHandler.getRequest().query.size ?? ""), 10);

             const page: number = Number.isFinite(requestedPage) && requestedPage > 0 ?
             requestedPage : config.HTTP_REQUEST.PAGE_OFFSET;

            // Never more than SERVER.MAX_PAGE_SIZE rows in one page (the default size included)
            const maxPageSize = Number(config.SERVER.MAX_PAGE_SIZE) > 0 ? Number(config.SERVER.MAX_PAGE_SIZE) : 200;
            const size: number = Math.min(maxPageSize, Number.isFinite(requestedSize) && requestedSize > 0 ?
             requestedSize : config.HTTP_REQUEST.PAGE_SIZE);

             // Execute the get all action in the database
             await executeGetAllFunction(jwtData, httpExec, page, size);

        } catch (error: any) {
            // Return the general error response
            return await httpExec.generalError(error, reqHandler.getMethod(), this.controllerName);
        }
    }




   /**************************************************** */
   //                    ADD MULTIPLE
   /**************************************************** */

    /**************************************************** */
    /*
        This function is used to insert multiple entities into the database.
        It performs the following steps:
        1. Validates the role of the user.
        2. Validates the regex of each entity in the array.
        3. Executes the function provided as a parameter for each entity.
        4. Returns { success: [...], errors: [...] } (errors with generic messages).
    /**************************************************** */
    async insertMultipleService(
        reqHandler: RequestHandler,
        executeInsertFunction: (jwtData: JWTObject | null, httpExec: HttpAction, item: any) => Promise<any>
    ): Promise<any> {
        const httpExec: HttpAction = reqHandler.getResponse().locals.httpExec;

        try {
            const validation: Validations = reqHandler.getResponse().locals.validation;
            const jwtData: JWTObject | null = reqHandler.getResponse().locals.jwtData ?? null;

            // Validate role only once before loop
            if (await this.validateRole(reqHandler, jwtData?.role, ConstFunctions.CREATE, httpExec) !== true) {
                return;
            }

            // Check if the request body is an array
            const data: any[] = reqHandler.getRequest().body;
            if (!Array.isArray(data)) {
                return httpExec.validationError(ConstMessagesJson.EXPECTED_OBJECT_ARRAY, [fieldError("body", "invalid")]);
            }

            const successList: any[] = [];
            const errorList: any[] = [];

            for (const [index, item] of data.entries()) {
                // Temporarily replace the request body for current validation
                const originalBody = reqHandler.getRequest().body;
                try {
                    reqHandler.getRequest().body = item;

                    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
                        errorList.push({ index, error: getMessage(ConstMessagesJson.INVALID_BODY_REQUEST), field_errors: [fieldError("body", "invalid")] });
                        continue;
                    }

                    // Validate regex patterns
                    const regexCheck = this.validateMultipleRegexPerItem(reqHandler, validation, item);
                    if (regexCheck !== true) {
                        errorList.push({ index, error: regexCheck });
                        continue;
                    }

                    // Add user_id if not present
                    let newItem = this.setUserId(item, jwtData?.id);
                    if (jwtData != null) {
                        newItem = await this.validateDynamicRoleAccessInsert(reqHandler, jwtData, newItem);
                    }
                    // Try to execute the actual insert
                    const inserted = await executeInsertFunction(jwtData, httpExec, newItem);
                    successList.push(inserted);
                } catch (error: any) {
                    errorList.push({ index, error: await this.itemErrorMessage(error, reqHandler) });
                } finally {
                    // Restore original body after insert
                    reqHandler.getRequest().body = originalBody;
                }
            }

            this.noteSavedRows(reqHandler, successList.length);
            return httpExec.successAction(
                { success: successList, errors: errorList },
                ConstHTTPRequest.INSERT_ENTRIES_SUCCESS
            );
        } catch (error: any) {
            return await httpExec.generalError(error, reqHandler.getMethod(), this.controllerName);
        }
    }



    async updateMultipleService(
        reqHandler: RequestHandler,
        executeUpdateFunction: (jwtData: JWTObject, httpExec: HttpAction, id: number | string, item: any
        ) => Promise<any>
      ): Promise<any> {
        const httpExec = reqHandler.getResponse().locals.httpExec;

        try {
            const validation = reqHandler.getResponse().locals.validation;
            const jwtData = reqHandler.getResponse().locals.jwtData ?? null;

            // 1) Validate user role once before looping
            if (await this.validateRole(reqHandler, jwtData?.role, ConstFunctions.UPDATE, httpExec ) !== true) {
                return;
            }

            // 2) Ensure request body is an array
            const data: any[] = reqHandler.getRequest().body;
            if (!Array.isArray(data)) {
                return httpExec.validationError(ConstMessagesJson.EXPECTED_OBJECT_ARRAY, [fieldError("body", "invalid")]);
            }

            // Owner scope for every item (users of a dynamic role only change their rows)
            await this.applyDynamicRoleScope(reqHandler, jwtData);

            const successList: any[] = [];
            const errorList: any[] = [];

            // 3) Iterate over each item
            for (const [index, item] of data.entries()) {

              // temporarily swap in the current item as req.body
              const originalBody = reqHandler.getRequest().body;
              try {
                  reqHandler.getRequest().body = item;

                  // 4) Check that an identifier is present
                  if (item === null || typeof item !== 'object' || item.id == null) {
                    errorList.push({ index, error: getMessage(ConstMessagesJson.MISSING_ID), field_errors: [fieldError("id", "required")] });
                    continue;
                  }

                  // 5) Validate regex constraints per item (on the item, not on its id)
                  const regexCheck = this.validateMultipleRegexPerItem(reqHandler, validation, item);
                  if (regexCheck !== true) {
                    errorList.push({ index, error: regexCheck });
                    continue;
                  }

                  // 6) Enforce dynamic-role access for this item
                  if ( jwtData != null && (await this.validateDynamicRoleAccess(reqHandler, httpExec, jwtData, item.id, false, false)) !== true ) {
                    errorList.push({ index, error: getMessage(ConstMessagesJson.UNAUTHORIZED_ITEM), reason: "unauthorized_item" });
                    continue;
                  }

                  // 7) Perform the actual update
                  const updated = await executeUpdateFunction(jwtData, httpExec, item.id, item);
                  successList.push(updated);
              } catch (e: any) {
                errorList.push({ index, error: await this.itemErrorMessage(e, reqHandler) });
              } finally {
                // 8) Restore original request body
                reqHandler.getRequest().body = originalBody;
              }
            }

            // 9) Return combined result
            return httpExec.successAction( { success: successList, errors: errorList }, ConstHTTPRequest.UPDATE_ENTRIES_SUCCESS);
        } catch (err: any) {
            return await httpExec.generalError(err, reqHandler.getMethod(), this.getControllerName());
        }
      }



/**
   * Bulk partial update:
   * - Validates role once.
   * - Expects body.ids: number[].
   * - Uses the rest of body as patch payload.
   * - For each id:
   *     • checks dynamic role access
   *     • runs per-item regex (if configured)
   *     • calls `executeUpdateFunction`
   * - Returns 200 with { success: [...], errors: [...] }.
   */
async updateMultipleByIdsService(
    reqHandler: RequestHandler,
    executeUpdateFunction: (jwtData: JWTObject | null, httpExec: HttpAction, id: number | string, payload: any) => Promise<any>
  ): Promise<any> {
    const httpExec = reqHandler.getResponse().locals.httpExec;

    try {
      const validation: Validations = reqHandler.getResponse().locals.validation;
      const jwtData: JWTObject = reqHandler.getResponse().locals.jwtData ?? null;

      // 1) Global role validation
      const validateRole = await this.validateRole(reqHandler, jwtData?.role, ConstFunctions.UPDATE, httpExec);
      if (validateRole !== true) return;

      // 2) Extract ids + payload (everything except ids)
      const body = reqHandler.getRequest().body ?? {};
      const ids = body.ids;
      const payload = { ...body };
      delete payload.ids;
      delete payload.id;

      if (!Array.isArray(ids)) {
        return httpExec.validationError(ConstMessagesJson.INVALID_BODY_REQUEST, [fieldError("body", "invalid")]);
      }

      // Owner scope for every id
      await this.applyDynamicRoleScope(reqHandler, jwtData);

      const successList: any[] = [];
      const errorList: { index: number; error: string; field_errors?: FieldError[]; reason?: string }[] = [];

      // 3) Loop over each id
      for (const [index, id] of ids.entries()) {
        // backup original body so later loops still see full body
        const originalBody = reqHandler.getRequest().body;
        reqHandler.getRequest().body = payload;

        try {
          // 3a) ID must exist
          if (id == null) {
            errorList.push({ index, error: getMessage(ConstMessagesJson.MISSING_ID), field_errors: [fieldError("id", "required")] });
            continue;
          }

          // 3b) Dynamic per‐item access control
          if (jwtData) {
            const accessOk = await this.validateDynamicRoleAccess(reqHandler, httpExec, jwtData, id, false, false);
            if (accessOk !== true) {
              errorList.push({ index, error: getMessage(ConstMessagesJson.UNAUTHORIZED_ITEM), reason: "unauthorized_item" });
              continue;
            }
          }

          // 3c) Per‐item regex validation
          const regexCheck = this.validateMultipleRegexPerItem(reqHandler, validation, payload);
          if (regexCheck !== true) {
            errorList.push({ index, error: regexCheck as string });
            continue;
          }

          // 3d) Perform the update
          const updated = await executeUpdateFunction(jwtData, httpExec, id, payload);
          successList.push(updated);
        } catch (err: any) {
          errorList.push({ index, error: await this.itemErrorMessage(err, reqHandler) });
        } finally {
          // restore for next iteration
          reqHandler.getRequest().body = originalBody;
        }
      }

      // 4) Return combined success/errors
      return httpExec.successAction(
        { success: successList, errors: errorList },
        ConstHTTPRequest.UPDATE_ENTRIES_SUCCESS
      );
    } catch (err: any) {
      return await httpExec.generalError(err, reqHandler.getMethod(), this.getControllerName());
    }
  }


    /**
   * Deletes multiple entities by their IDs.
   *
   * 1. Validates role once.
   * 2. Ensures body.ids is an array.
   * 3. Loops over each id, checks the dynamic (owner) access, attempts delete, collects successes & errors.
   */
    async deleteMultipleService(
        reqHandler: RequestHandler,
        executeDeleteFunction: (jwtData: JWTObject | null, httpExec: HttpAction, id: number|string) => Promise<any>
    ): Promise<any> {
        const httpExec = reqHandler.getResponse().locals.httpExec;
        try {
        const jwtData     = reqHandler.getResponse().locals.jwtData ?? null;

        // 1) role check once
        if (await this.validateRole(reqHandler, jwtData?.role, ConstFunctions.DELETE, httpExec) !== true) {
            return;
        }

        // 2) get ids[]
        const body = reqHandler.getRequest().body ?? {};
        if (!Array.isArray(body.ids)) {
            return httpExec.paramsError();
        }

        // Owner scope for every id
        await this.applyDynamicRoleScope(reqHandler, jwtData);

        const success: any[] = [];
        const errors: { index: number; error: string; field_errors?: FieldError[]; reason?: string }[] = [];

        // 3) loop
        for (const [i, id] of body.ids.entries()) {
            try {
            if (id == null) {
                errors.push({ index: i, error: getMessage(ConstMessagesJson.MISSING_ID), field_errors: [fieldError("id", "required")] });
                continue;
            }

            // (before, the promise was not awaited, so this check never refused anything)
            if (jwtData != null && await this.validateDynamicRoleAccess(reqHandler, httpExec, jwtData, id, false, false) !== true) {
              errors.push({ index: i, error: getMessage(ConstMessagesJson.UNAUTHORIZED_ITEM), reason: "unauthorized_item" });
              continue;
            }

            // actual delete (logical vs hard based on handler)
            const result = await executeDeleteFunction(jwtData, httpExec, id);
            success.push({ id, result });
            } catch (err: any) {
            errors.push({ index: i, error: await this.itemErrorMessage(err, reqHandler) });
            }
        }

        // 4) respond 200 with per-item outcome
        return httpExec.successAction(
            { success, errors },
            ConstHTTPRequest.DELETE_ENTRIES_SUCCESS
        );

        } catch (err: any) {
        return await httpExec.generalError(err, reqHandler.getMethod(), this.getControllerName());
        }
    }
}
