import { RequestHandler, GenericController } from "@TenshiJS/modules/index";
import HttpAction from "@TenshiJS/helpers/HttpAction";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { requiredFields } from "@TenshiJS/errors/FieldErrors";
import { ConstFunctions, ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { UnitDynamicCentral } from "@TenshiJS/entity/UnitDynamicCentral";
import { allowedUdcTypes, udcBodyProblem, udcFieldErrors } from "@TenshiJS/builtin/udc/validations/UdcValidations";
import UdcRepository from "@TenshiJS/builtin/udc/repositories/UdcRepository";

/*
    The generic CRUD of the UDC lists, with one more check before every create and edit (also the
    bulk ones): the type must be one of the types of the modules or of UDC.TYPES, and metadata a
    small JSON object (see UdcValidations.ts). A wrong body answers 400 and nothing is written.
    The lists are read through UdcRepository, which keeps them in the cache.
*/
export default class UdcController extends GenericController {

    constructor() {
        super(UnitDynamicCentral, new UdcRepository());
    }

    /** 400 with the problem of the body, or null when it can be written. */
    private rejectBody(reqHandler: RequestHandler): Promise<any> | null {
        const body = reqHandler.getRequest().body;
        const httpExec: HttpAction = reqHandler.getResponse().locals.httpExec;
        const problem = udcBodyProblem(body);
        if (problem !== null) return Promise.resolve(httpExec.dynamicError(ConstStatusJson.VALIDATIONS, problem));
        const errors = udcFieldErrors(body);
        return errors.length === 0 ? null : Promise.resolve(httpExec.validationError(ConstMessagesJson.INVALID_FIELDS, errors));
    }

    /** What only a new row needs: without a code (the screen of the lists never asks for one) it is made from the type. */
    private rejectNew(reqHandler: RequestHandler): Promise<any> | null {
        const body = reqHandler.getRequest().body ?? {};
        const rows: any[] = Array.isArray(body) ? body : [body];
        // A row that is not an object is answered by the list, in its place, and the others are written
        if (rows.every(row => row === null || typeof row !== "object" || (row.code ?? "") !== "" || (row.type ?? "") !== "")) return null;
        const httpExec: HttpAction = reqHandler.getResponse().locals.httpExec;
        return Promise.resolve(httpExec.validationError(ConstMessagesJson.REQUIRED_FIELDS, requiredFields(["type"])));
    }

    async insert(reqHandler: RequestHandler): Promise<any> {
        return this.rejectBody(reqHandler) ?? this.rejectNew(reqHandler) ?? super.insert(reqHandler);
    }

    async update(reqHandler: RequestHandler): Promise<any> {
        return this.rejectBody(reqHandler) ?? super.update(reqHandler);
    }

    async insertMultiple(reqHandler: RequestHandler): Promise<any> {
        return this.rejectBody(reqHandler) ?? this.rejectNew(reqHandler) ?? super.insertMultiple(reqHandler);
    }

    async updateMultiple(reqHandler: RequestHandler): Promise<any> {
        return this.rejectBody(reqHandler) ?? super.updateMultiple(reqHandler);
    }

    async updateMultipleByIds(reqHandler: RequestHandler): Promise<any> {
        return this.rejectBody(reqHandler) ?? super.updateMultipleByIds(reqHandler);
    }

    /** GET /udc/types: the types a row may have now (the modules that are on, and UDC.TYPES). */
    async types(reqHandler: RequestHandler): Promise<any> {
        const httpExec: HttpAction = reqHandler.getResponse().locals.httpExec;
        try {
            const jwtData: JWTObject | null = reqHandler.getResponse().locals.jwtData ?? null;
            if (await this.validateRole(reqHandler, jwtData?.role, ConstFunctions.GET_ALL, httpExec) !== true) return;
            return httpExec.successAction(allowedUdcTypes(), ConstHTTPRequest.GET_ALL_SUCCESS);
        } catch (error) {
            return httpExec.generalError(error, reqHandler.getMethod(), this.getControllerName());
        }
    }
}
