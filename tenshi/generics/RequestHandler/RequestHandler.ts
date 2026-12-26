import { Request, Response, 
    IAdapterFromBody, FindManyOptions} from 'tenshi/generics/index';
import type { ListSpec } from 'tenshi/generics/ListQuery';

/** The options of a route built with .transactional() (see RequestTransaction.ts). */
export interface TransactionalOptions {
    /** Times the route runs again after a deadlock or a lock timeout (default DB.TRANSACTION_RETRIES) */
    retries?: number;
}

/*
This class is an object to send into Controllers to do some necessary functionallities
as regex validate, is remove logical, if need role validations, and others.
*/
export default class RequestHandler {
private res: Response;
private req: Request;
private method: string = "";
private module: string = "";
private adapter: IAdapterFromBody;
private requireValidateRole: boolean = false;
private requireLogicalRemove: boolean = false;
private regexValidatorList: [string, string][] | null = null;
private requiredFieldsList: Array<string> | null = null;
private requiredFieldNames: Array<string> | null = null;
private filters: FindManyOptions | null = null;
private codeMessageResponse: string | null = null;
private requireIdFromQueryParam: boolean = true;
private dynamicRoleList: Array<[string, string]> | null = null;
private transactionalOptions: TransactionalOptions | null = null;
//The permission of the route (requirePermission), the owner field of its rows, and the scope
//the role of the user got for this request ("own" = only its rows)
private requiredPermission: string | null = null;
private ownerField: string | null = null;
private permissionScope: "own" | "all" | null = null;
//The AI credits the route needs available (requireCredits)
private requiredCredits: number | null = null;
//2.1p.2: the action whose price in credits the route charges (spendCredits)
private creditAction: string | null = null;
//The limit of the plan the route spends, one per row it saves (spendQuota), and the one its deleted rows give back (returnQuota)
private spentQuota: string | null = null;
private returnedQuota: string | null = null;
//What the list of the route allows: sort, order, q and filters (setListQuery, see ListQuery.ts)
private listSpec: ListSpec | null = null;

constructor(res: Response, req: Request, 
           method: string, 
           module: string,
           adapter: IAdapterFromBody, 
           requireValidateRole: boolean,
           requireLogicalRemove: boolean,
           regexValidatorList: [string, string][] | null,
           requiredFieldsList: Array<string> | null,
           filters: FindManyOptions,
           codeMessageResponse: string | null,
           requireIdFromQueryParam: boolean,
           dynamicRoleList: Array<[string, string]> | null,
           transactionalOptions: TransactionalOptions | null = null,
           requiredPermission: string | null = null,
           ownerField: string | null = null,
           requiredCredits: number | null = null,
           listSpec: ListSpec | null = null,
           requiredFieldNames: Array<string> | null = null) {
   this.requiredFieldNames = requiredFieldNames;
   this.listSpec = listSpec;
   this.requiredCredits = requiredCredits;
   this.requiredPermission = requiredPermission;
   this.ownerField = ownerField;
   this.dynamicRoleList = dynamicRoleList;
   this.transactionalOptions = transactionalOptions;
   this.res = res;
   this.req = req;
   this.method = method;
   this.module = module;
   this.adapter = adapter;
   this.requireValidateRole = requireValidateRole;
   this.requireLogicalRemove = requireLogicalRemove;
   this.regexValidatorList = regexValidatorList;
   this.requiredFieldsList = requiredFieldsList;
   this.filters = filters;
   this.codeMessageResponse = codeMessageResponse;
   this.requireIdFromQueryParam = requireIdFromQueryParam;
}

    // Getters
    getResponse(): Response {
    return this.res;
    }

    getRequest(): Request {
    return this.req;
    }

    getMethod(): string {
    return this.method;
    }

    getModule(): string {
    return this.module;
    }

    getCodeMessageResponse(): string | null {
    return this.codeMessageResponse;
    }

    getAdapter(): IAdapterFromBody {
    return this.adapter;
    }

    getRoleValidation(): boolean {
    return this.requireValidateRole;
    }

    getLogicalDelete(): boolean {
    return this.requireLogicalRemove;
    }

    getRegexValidatorList(): [string, string][] | null {
    return this.regexValidatorList;
    }

    getRequiredFieldsList(): Array<string> | null {
    return this.requiredFieldsList;
    }

    /** The names of the required fields, in the order of the list of values (null when the route did not say them). */
    getRequiredFieldNames(): Array<string> | null {
    return this.requiredFieldNames;
    }

    setFilters(filters: FindManyOptions): void {
        this.filters = filters;
    }

    getFilters(): FindManyOptions | null {
        return this.filters;
    }

    getRequiredIdFromQuery(): boolean {
        return this.requireIdFromQueryParam;
    }

    getDynamicRoleList(): Array<[string, string]> | null {
        return this.dynamicRoleList;
    }

    /** The options of .transactional(), or null when the route is not one transaction. */
    getTransactional(): TransactionalOptions | null {
        return this.transactionalOptions;
    }

    /** The permission of requirePermission("x.y"), or null (then isValidateRole decides). */
    getRequiredPermission(): string | null {
        return this.requiredPermission;
    }

    /** The field with the owner of the rows (setOwnerField), for the scope "own". */
    getOwnerField(): string | null {
        return this.ownerField;
    }

    /** The scope the role of the user has for this request (set by the permission check). */
    getPermissionScope(): "own" | "all" | null {
        return this.permissionScope;
    }

    setPermissionScope(scope: "own" | "all"): void {
        this.permissionScope = scope;
    }

    /** What the list of the route allows (setListQuery), or null: sort, order, q and the filters are ignored. */
    getListSpec(): ListSpec | null {
        return this.listSpec;
    }

    /** The AI credits of requireCredits(n), or null (the route needs none). */
    getRequiredCredits(): number | null {
        return this.requiredCredits;
    }

    /** 2.1p.2: the action of spendCredits(code) whose price the route charges, or null (it charges none). */
    getCreditAction(): string | null {
        return this.creditAction;
    }

    /** 2.1p.2: set by RequestHandlerBuilder.spendCredits(code). */
    setCreditAction(code: string | null): void {
        this.creditAction = code;
    }

    /** The limit of the plan of spendQuota(metric): one per row the route saves; null: none. */
    getSpentQuota(): string | null {
        return this.spentQuota;
    }

    /** The limit of the plan of returnQuota(metric): each row the route deletes gives its place back; null: none. */
    getReturnedQuota(): string | null {
        return this.returnedQuota;
    }

    /** Set by RequestHandlerBuilder.spendQuota(metric) and returnQuota(metric). */
    setQuotas(spent: string | null, returned: string | null): void {
        this.spentQuota = spent;
        this.returnedQuota = returned;
    }
}
   

