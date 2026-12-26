import JWTObject  from 'tenshi/objects/JWTObject';
import Validations  from 'tenshi/helpers/Validations';
import HttpAction from 'tenshi/helpers/HttpAction';
import IGenericRepository from 'tenshi/generics/Repository/IGenericRepository';
import {  RequestHandler } from 'tenshi/generics/index';
import { ConstStatusJson, ConstMessagesJson, ConstGeneral, ConstRegex } from "tenshi/consts/Const";
import { PasswordPolicy, answerPasswordPolicy, subjectOfBody } from "tenshi/security/PasswordPolicy";
import { isSuperAdminRole } from "tenshi/rbac/SuperAdmin";
import { getPermissionService } from "tenshi/rbac/PermissionService";
import { legacyPermissionKey } from "tenshi/rbac/PermissionCatalog";
import { answerSupportNotAllowed, supportDenies } from "tenshi/tenancy/PlatformGuard";

import { FindManyOptions } from 'typeorm';
import { merge } from 'lodash';

// A7 (moved to tenshi/rbac/SuperAdmin.ts in A2a): still exported from here for the code that imports them
export { getSuperAdminRole, isSuperAdminRole } from "tenshi/rbac/SuperAdmin";

/**
 * The field that holds the owner of a row for the scope "own": the one of setOwnerField(), else
 * the field of the first rule of setDynamicRoleValidationByEntityField(), else null.
 */
export function ownerFieldOf(reqHandler: RequestHandler): string | null {
    return reqHandler.getOwnerField() ?? reqHandler.getDynamicRoleList()?.[0]?.[1] ?? null;
}


export default  class GenericValidation{

    private repository : IGenericRepository;

    public setRepository(repository: IGenericRepository){ 
        this.repository = repository;
    }

    public getValidationRepository(): IGenericRepository {
        return this.repository;
    }

    /**
         * This function validates the role of the user.
         * 
         * @param {RequestHandler} reqHandler - The request handler object.
         * @param {string} role - The role of the user.
         * @param {string} action - The action to be performed.
         * @param {HttpAction} httpAction - The HTTP action object.
         * @return {Promise<any>} - A promise that resolves to the result of the validation.
         */
    public async validateRole(reqHandler: RequestHandler, role: string | null | undefined, action: string,  httpAction: HttpAction): Promise<any> {
        const allowed = await this.validatePermission(reqHandler, role, action, httpAction);
        if (allowed !== true) return allowed;
        const withinPlan = await this.validateQuota(reqHandler, httpAction);
        return withinPlan === true ? this.validateCredits(reqHandler, httpAction) : withinPlan;
    }

    /** A route built with spendQuota(metric): its rows have to fit in the limit of the plan (402 or 429 otherwise). */
    private async validateQuota(reqHandler: RequestHandler, httpAction: HttpAction): Promise<any> {
        if ((reqHandler.getSpentQuota?.() ?? null) === null) return true;
        // Loaded here: the quotas reach the repositories, which load this file
        const { startQuotaSpend } = require("tenshi/billing/RouteQuota");
        return startQuotaSpend(reqHandler, httpAction);
    }

    /**
     * A route built with requireCredits(n) needs n available AI credits for the user (or its
     * organization): 402 otherwise. One built with spendCredits(code) reserves the price of the action
     * (402 without enough). Nothing is required while the module credits is off.
     */
    private async validateCredits(reqHandler: RequestHandler, httpAction: HttpAction): Promise<any> {
        const credits = reqHandler.getRequiredCredits();
        const userId = String(reqHandler.getResponse().locals.jwtData?.id ?? "");
        if (credits !== null) {
            // Loaded here: the credits reach the repositories, which load this file
            const { hasCredits, answerNoCredits } = require("tenshi/credits/RequireCredits");
            if (!(await hasCredits(userId, credits))) {
                return answerNoCredits(httpAction, userId);
            }
        }
        const action = reqHandler.getCreditAction();
        if (action === null) return true;
        // 2.1p.2: spendCredits(code): the price of the action is reserved now and charged (or released) when the answer ends
        const { startCreditSpend, answerInsufficientCredits, isCreditRefusal } = require("tenshi/credits/SpendCredits");
        try {
            await startCreditSpend(reqHandler.getResponse(), userId, action);
            return true;
        } catch (error) {
            if (isCreditRefusal(error)) return answerInsufficientCredits(httpAction, action, error);
            throw error;
        }
    }

    private async validatePermission(reqHandler: RequestHandler, role: string | null | undefined, action: string,  httpAction: HttpAction): Promise<any> {
        /**
         * Validates the permission of the user for this request (the roles of the database, see
         * tenshi/rbac/PermissionService.ts):
         *  - a route with requirePermission("x.y") needs that permission;
         *  - else a route with isValidateRole(module) needs "<module>.<action>" ("document.create"),
         *    the names of Tenshi 1.x.
         * A route that validates roles never runs without a role: when the request has no JWT
         * (a public route by mistake), it is refused instead of skipping the validation.
         * When the role has the permission only for its own rows (scope "own"), the request is
         * limited to the rows whose owner field (setOwnerField) is the user; a route without an
         * owner field refuses it (403: it cannot limit the rows).
         *
         * @returns {Promise<any>} true, or the answer already sent (400, 401 or 403).
         */
        const requiredPermission = reqHandler.getRequiredPermission();
        if (requiredPermission === null && !reqHandler.getRoleValidation()) {
            return true;
        }

        // If the module is empty, return an error.
        if (requiredPermission === null && reqHandler.getModule() == "") {
            return httpAction.dynamicError(ConstStatusJson.ERROR, ConstMessagesJson.ROLE_MODULE_ERROR);
        }

        // No JWT (or a JWT without role): nobody to authorize
        if (role === null || role === undefined || role === "") {
            return httpAction.unauthorizedError(ConstMessagesJson.ROLE_AUTH_ERROR);
        }

        const key = requiredPermission ?? legacyPermissionKey(reqHandler.getModule(), action);
        // Roles per company: the role is the company's version of it (the organization of the token)
        const organization = reqHandler.getResponse().locals.jwtData?.org;
        const organizationId = typeof organization === "string" && organization !== "" ? organization : null;
        const decision = await getPermissionService().check(role, key, organizationId);

        // The user is known but the role has no permission for this: 403 (before 2.0 it was 401,
        // which clients read as "log in again")
        if (!decision.allowed) {
            return httpAction.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
        }
        // A support visit in write mode may not hand the company over nor close it (403 support_not_allowed)
        if (supportDenies(reqHandler.getResponse().locals.jwtData, key)) {
            return answerSupportNotAllowed(httpAction);
        }
        // Multi-tenant: these rows belong to people of every company, so the role of a company (its owner too) only reaches its own ones
        const onlyOwnRows = decision.scope === "all" && ownerFieldOf(reqHandler) !== null
            && await getPermissionService().isPlatformPermissionOfCompanyRole(role, key, organizationId);
        if (decision.scope === "own" || onlyOwnRows) {
            if (ownerFieldOf(reqHandler) === null) {
                return httpAction.forbiddenError(ConstMessagesJson.PERMISSION_SCOPE_UNSUPPORTED);
            }
            reqHandler.setPermissionScope("own");
        }

        return true;
    }

    /** The owner field when the role only has its own rows for this request (scope "own"), else null. */
    private ownScopeField(reqHandler: RequestHandler): string | null {
        return reqHandler.getPermissionScope() === "own" ? ownerFieldOf(reqHandler) : null;
    }

    /**
     * Validates the required fields of the body JSON.
     * 
     * @param {RequestHandler} reqHandler - The request handler object.
     * @param {Validations} validation - The validations object.
     * @return {boolean} - Returns true if all the required fields are present, false otherwise.
     */
    public validateRequiredFields(reqHandler: RequestHandler, validation: Validations): boolean {
        // Check if the required fields list is not null
        if (reqHandler.getRequiredFieldsList() != null) {
            // Validate the required fields
            if (!validation.validateRequiredFields(reqHandler.getRequiredFieldsList(), reqHandler.getRequiredFieldNames())) {
                // If any of the required fields are missing, return false
                return false;
            }
        }

        // If all the required fields are present, return true
        return true;
    }

    public validateMultipleRequiredFields(listRequiredFields: string[] | null, item: any): boolean {
        if (!listRequiredFields || listRequiredFields.length === 0) {
            return false;
        }

        return listRequiredFields.every(field => {
            const value = item[field];
            return value !== undefined && value !== null && value !== '';
        });
    }

/**
 * Validates multiple regex rules against a specific object.
 * It assumes the list of regex keys are provided via reqHandler.getRegexValidatorList(),
 * and will extract the matching fields from the given `dataItem`.
 *
 * @param {RequestHandler} reqHandler - The request handler with regex validator config.
 * @param {Validations} validation - The validation instance to use.
 * @param {any} dataItem - The specific object from the request array to validate.
 * @returns {boolean} - Returns true if all validations pass, false otherwise.
 */
    public validateMultipleRegexPerItem(
        reqHandler: RequestHandler,
        validation: Validations,
        item: any
    ): boolean | string {
        const regexValidatorList = reqHandler.getRegexValidatorList();
    
        if (!regexValidatorList || regexValidatorList.length === 0) return true;
    
        const perItemRegexList: [string, string][] = regexValidatorList.map(([regexKey, field]) => {
            return [regexKey, item[field] ?? ""];
        });
    
        return validation.validateMultipleRegexPerItem(perItemRegexList);
    }
    
    /**
     * Validates the regex of any fields.
     * It checks if the request handler object contains a list of regex validators.
     * If it does, it validates the multiple regex using the validation object.
     * 
     * @param {RequestHandler} reqHandler - The request handler object.
     * @param {Validations} validation - The validations object.
     * @returns {boolean} - Returns true if all the regex validations pass, false otherwise.
     */
    public validateRegex(reqHandler: RequestHandler, validation: Validations): boolean {
        // Check if the request handler object contains a list of regex validators
        if (reqHandler.getRegexValidatorList() != null) {
            // Validate the multiple regex using the validation object
            return validation.validateMultipleRegex(reqHandler.getRegexValidatorList());
        }

        // If all the regex validations pass, return true
        return true;
    }

    /**
     * Validates the password of the body against the password policy (AUTH.PASSWORD_POLICY) when the route lists the
     * rule PASSWORD_REQUIRED_REGEX in its regex validations and the body has a password. On a failure it answers
     * a 400 with data { field: "password", rules: [...] } and returns false.
     *
     * @param {RequestHandler} reqHandler - The request handler object.
     * @returns {Promise<boolean>} - true when there is nothing to check or the password follows the policy.
     */
    public async validatePasswordPolicy(reqHandler: RequestHandler): Promise<boolean> {
        const entry = reqHandler.getRegexValidatorList()?.find(([key]) => key === ConstRegex.PASSWORD_REQUIRED_REGEX);
        // A password that is not sent is not checked (use the required fields for that)
        if (!entry || entry[1] === null || entry[1] === undefined) return true;

        const rules = await PasswordPolicy.check(entry[1], subjectOfBody(reqHandler.getRequest().body));
        if (rules.length === 0) return true;
        answerPasswordPolicy(reqHandler.getResponse().locals.httpExec, rules);
        return false;
    }

    /**
     * Sets the user ID in the body object if the ID is not present.
     * This function checks if the user ID is present in the body object.
     * If it is not present, it sets the user ID with the provided ID.
     *
     * @param {any} body - The body object containing the user ID
     * @param {number} id - The ID to set in the user ID field if it is not present in the body object
     * @return {any} - The modified body object with the user ID field set
     */
    public setUserId(body: any, id: number | string | null | undefined): any {
        // Without a body or without an id (a request without JWT) there is nothing to set
        if (body === null || body === undefined || typeof body !== 'object' || id === null || id === undefined) {
            return body;
        }

        // Check if the user ID is not present in the body object
        if (!(ConstGeneral.USER_ID in body) || body.user_id === undefined) {
            // If the user ID is not present, set the user ID with the provided ID
            body.user_id = id;
        }

        // Return the modified body object with the user ID field set
        return body;
    }

 
    /**
     * Validates if the user has access to a dynamic role.
     * This function checks if the user has access to a dynamic role based on the provided ID or code.
     * If the user does not have access, it returns an unauthorized error response.
     * Just works with Get by id, Get by code, Update and Delete methods.
     *
     * @param {RequestHandler} reqHandler - The request handler object.
     * @param {HttpAction} httpExec - The HTTP action object.
     * @param {JWTObject} jwtData - The JWT data object containing user information.
     * @param {number | string} idOrCode - The ID or code of the entity to validate access for.
     * @param {boolean} byCode - true when [idOrCode] is a code (get by code); ids may be numbers or UUID strings.
     * @param {boolean} reportErrors - false to only return the result (bulk operations collect per-item errors).
     * @return {Promise<boolean>} - Returns true if the user has access, false otherwise.
     */
    protected async validateDynamicRoleAccess(
        reqHandler: RequestHandler,
        httpExec: HttpAction,
        jwtData: JWTObject,
        idOrCode: number | string,
        byCode: boolean = false,
        reportErrors: boolean = true
    ): Promise<boolean> {
        const isSuperAdmin = isSuperAdminRole(jwtData?.role);
        const dynamicRoleList = reqHandler.getDynamicRoleList() ?? [];
        // A permission with the scope "own" limits the request to the rows of the user too
        const ownField = this.ownScopeField(reqHandler);
        const ownerRules: Array<[string, string]> = ownField !== null
            ? [...dynamicRoleList, [String(jwtData?.role), ownField]] : dynamicRoleList;

        // Without required validation (or for the super admin) access is allowed
        if (!this.validatesAccess(reqHandler) || isSuperAdmin || ownerRules.length === 0) return true;

        // Get the entity by its id or by its code
        let entity: any = null;
        if (!byCode) {
            entity = await this.repository.findById(idOrCode, reqHandler.getLogicalDelete(), reqHandler.getFilters());
        } else {
            entity = await this.repository.findByCode(String(idOrCode), reqHandler.getLogicalDelete(), reqHandler.getFilters());
        }

        if (!entity) {
            if (reportErrors) httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
            return false;
        }

        for (const [role, field] of ownerRules) {

            if (jwtData.role === role && jwtData.id != null) {
                const fieldValue = this.getNestedField(entity, field);

                if (fieldValue === null || fieldValue === undefined || String(fieldValue) !== String(jwtData.id)) {
                    // A row of another user: 403 (the user is known, the row is not theirs)
                    if (reportErrors) httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
                    return false;
                }
            }
        }

        return true;
    }

    /**
     * Adds the owner condition of the dynamic role validation (for example `user_id = <jwt id>`
     * for the roles of setDynamicRoleValidationByEntityField) to the filters of the request
     * handler, so the repository can only read or change the rows of that user.
     * The super admin, and routes without dynamic validation, keep their filters as they are.
     *
     * @returns the filters to use (also stored in the request handler).
     */
    protected async applyDynamicRoleScope(reqHandler: RequestHandler, jwtData: JWTObject | null): Promise<FindManyOptions | null> {
        if (jwtData === null || jwtData === undefined) {
            return reqHandler.getFilters();
        }

        const dynamicWhere = await this.validateDynamicRoleAccessGetByFiltering(reqHandler, jwtData);
        if (Object.keys(dynamicWhere).length === 0) {
            return reqHandler.getFilters();
        }

        const existingFilters: FindManyOptions = reqHandler.getFilters() ?? {};
        const existingWhere: any = existingFilters.where;
        const where = Array.isArray(existingWhere)
            ? existingWhere.map((branch: any) => merge({}, branch, dynamicWhere))
            : merge({}, existingWhere ?? {}, dynamicWhere);

        const combinedFilters: FindManyOptions = { ...existingFilters, where };
        reqHandler.setFilters(combinedFilters);
        return combinedFilters;
    }
    
    private getNestedField(obj: any, path: string): any {
        return path.split('.').reduce((acc, key) => acc?.[key], obj);
    }

    /**
     * 
     * @param reqHandler 
     * @param jwtData 
     * @returns 
     */
    protected async validateDynamicRoleAccessGetByFiltering(
        reqHandler: RequestHandler,
        jwtData: JWTObject,
    ): Promise<object> {

        let where = {};
        const isSuperAdmin = isSuperAdminRole(jwtData?.role);
        const dynamicRoleList = reqHandler.getDynamicRoleList() ?? [];

        // Without required validation (or for the super admin) nothing is added
        if (!this.validatesAccess(reqHandler) || isSuperAdmin) return where;

        // The rule of the role of the user, else the scope "own" of its permission
        const match = dynamicRoleList.find(([roleName]) => roleName === jwtData.role);
        const fieldPath = match ? match[1] : this.ownScopeField(reqHandler);
        if (fieldPath !== null) {
            where = this.setNestedValueToObjectPath(where, fieldPath, jwtData.id);
        }

        return where;
    }

    /** Whether the request checks permissions (isValidateRole or requirePermission). */
    private validatesAccess(reqHandler: RequestHandler): boolean {
        return reqHandler.getRoleValidation() || reqHandler.getRequiredPermission() !== null;
    }

    /**
     * 
     * @param obj 
     * @param path 
     * @param value 
     * @returns 
     */
    setNestedValueToObjectPath(obj: any, path: string, value: any): any {
        const keys = path.split(".");
        let current = obj;
    
        for (let i = 0; i < keys.length - 1; i++) {
          const key = keys[i];
          if (!current[key]) current[key] = {};
          current = current[key];
        }
    
        current[keys[keys.length - 1]] = value;
        return obj;
    }




    protected async validateDynamicRoleAccessInsert(
        reqHandler: RequestHandler,
        jwtData: JWTObject,
        body:any
    ): Promise<object> {

        const isSuperAdmin = isSuperAdminRole(jwtData?.role);
        const dynamicRoleList = reqHandler.getDynamicRoleList() ?? [];
        // With the scope "own" the new row belongs to the user
        const ownField = this.ownScopeField(reqHandler);
        const ownerRules: Array<[string, string]> = ownField !== null
            ? [...dynamicRoleList, [String(jwtData?.role), ownField]] : dynamicRoleList;

        if (!isSuperAdmin) {
            for (const [role, field] of ownerRules) {
                if (jwtData?.role === role && jwtData.id != null) {
                    body = this.setNestedValueToObjectPath(body, field, jwtData.id);
                }
            }
        }


        return body;
    }
    
    /**
     * Validates if the request handler has filters.
     * This function checks if the filters are set in the request handler.
     * If filters are not provided, it returns an error response.
     *
     * @param {RequestHandler} reqHandler - The request handler object.
     * @param {HttpAction} httpExec - The HTTP action object.
     * @return {boolean | any} - Returns true if filters are present, otherwise returns an error response.
     */
    public validateHaveFilters(reqHandler: RequestHandler, httpExec: HttpAction): any {
        if (reqHandler.getFilters() == null) {
            return httpExec.paramsError(); // Return error response if filters are not provided
        }
        return true;
    }

    /**
     * Retrieves the ID from the query parameters.
     * 
     * @param {Validations} validation - The validation object.
     * @param {HttpAction} httpExec - The HTTP action object.
     * @return {number | null} - The ID from the query parameters or null if validation fails.
     */
    public getIdFromQuery(validation: Validations, httpExec: HttpAction): number | string | null {
        // Validate the ID from the query parameters
        const id = validation.validateIdFromQuery();

        // If the ID is null (validation failed), return a parameter error
        if(id == null){
            httpExec.paramsError();
            return null;
        }

        // Return the ID from the query parameters
        return id;
    }

    /**
     * Retrieves the code from the query parameters.
     * 
     * @param {Validations} validation - The validation object.
     * @param {HttpAction} httpExec - The HTTP action object.
     * @return {string | null} - The code from the query parameters or null if validation fails.
     */
    public getCodeFromQuery(validation: Validations, httpExec: HttpAction): string | null {
        // Validate the code from the query parameters
        const code = validation.validateCodeFromQuery();

        // If the code is null (validation failed), return a parameter error
        if(code == null){
            // Return a parameter error
            httpExec.paramsError();
            return null;
        }

        // Return the code from the query parameters
        return code;
    }
}