import { Request, Response,
   IAdapterFromBody,  FindManyOptions,
   IRequestHandlerBuilder, RequestHandler} from 'tenshi/generics/index';
import { TransactionalOptions } from 'tenshi/generics/RequestHandler/RequestHandler';
import { stopProbe } from 'tenshi/openapi/RouteProbe';
import type { ListSpec } from 'tenshi/generics/ListQuery';

/*
This class is the design patterns builder for the object Request handlers
With this pattern, you can add only the necessary data for run into the Generic Controller
The only 2 required fields are request and response into the constructor

*/
export default class RequestHandlerBuilder implements IRequestHandlerBuilder {
private res: Response;
private req: Request;
//this variable is the name of the method to save on logs
private method: string = '';
//this variable is the name of the module
private module: string = '';
//this variable is the code of message response, to send from request handler
private codeMessageResponse: string | null = null;
//add specific adapter
private adapter: IAdapterFromBody;
//if you need to validate role, set it on true
private requireValidateRole: boolean = false;
//If the table has a logical remove, use it
private requireLogicalRemove: boolean = false;
//the list of regular expression
private regexValidatorList: [string, string][];
//List of required fields
private requiredFieldsList: Array<string>;
//The names of the required fields (same order), for data.errors
private requiredFieldNames: Array<string> | null = null;
//the filters for the gets
private filters: FindManyOptions;
//If the update service need the id required into url, by default it is true
private requireIdFromQueryParam: boolean = true;
//if the user need to validate the function with his current role, and specific field entity
private dynamicRoleList: Array<[string, string]> | null = null;
//if the whole route is one database transaction (null = it is not)
private transactionalOptions: TransactionalOptions | null = null;
//The permission the route needs, and the field with the owner of its rows (scope "own")
private requiredPermission: string | null = null;
private ownerField: string | null = null;
//The AI credits the route needs available (module credits)
private requiredCredits: number | null = null;
//2.1p.2: the action whose price in credits the route charges (module credits)
private creditAction: string | null = null;
//The limits of the plan the route spends and gives back (tenshi/billing/RouteQuota.ts)
private spentQuota: string | null = null;
private returnedQuota: string | null = null;
//What the list of the route allows (sort, order, q, filters)
private listSpec: ListSpec | null = null;

constructor(res: Response, req: Request) {
  this.res = res;
  this.req = req;
}
  setDynamicRoleValidationByEntityField(dynamicRoleList: Array<[string, string]>): IRequestHandlerBuilder {
    this.dynamicRoleList = dynamicRoleList;
    return this;
  }

  
isRequireIdFromQueryParams(isRequired : boolean): IRequestHandlerBuilder {
  this.requireIdFromQueryParam = isRequired;
  return this;
}

//The VALUES of the required fields (req.body.email...) and, optionally, their names in the same order: the answer
//of a missing field then says which one (data.errors: [{ field, code: "required" }])
setRequiredFiles(requiredFieldsList: Array<string>, requiredFieldNames: Array<string> | null = null): IRequestHandlerBuilder {
  this.requiredFieldsList = requiredFieldsList;
  this.requiredFieldNames = requiredFieldNames;
  return this;
}

//Set filters for get many into Type ORM
setFilters(filters: FindManyOptions): IRequestHandlerBuilder {
  this.filters = filters;
  return this;
}

//Set the name of the method to register into logs
setMethod(method: string): IRequestHandlerBuilder {
  this.method = method;
  return this;
}

setCodeMessageResponse(codeMessage: string): IRequestHandlerBuilder {
  this.codeMessageResponse = codeMessage;
  return this;
}

//Set the adapter of the current entity 
setAdapter(adapter: IAdapterFromBody): IRequestHandlerBuilder {
  this.adapter = adapter;
  return this;
}

//Add list of strings to send into regex multiple validation
setRegexValidation(regexValidatorList: [string, string][]): IRequestHandlerBuilder {
  this.regexValidatorList = regexValidatorList;
  return this;
}

//If the user need to validate the function with his current role
isValidateRole(module: string): IRequestHandlerBuilder {
  this.module = module;
  this.requireValidateRole = true;
  return this;
}

//if is a remove or get, add this to set this functions as a logical remove
isLogicalDelete(): IRequestHandlerBuilder {
  this.requireLogicalRemove = true;
  return this;
}

//The whole route is one database transaction: every repository joins it, an error answer rolls
//everything back, and a deadlock runs the route again (see RequestTransaction.ts)
transactional(options: TransactionalOptions = {}): IRequestHandlerBuilder {
  this.transactionalOptions = { ...options };
  return this;
}

//The route needs this permission ("payment.update", "role.manage"), checked against the roles of the
//database (see tenshi/rbac). It replaces the "<module>.<action>" of isValidateRole
requirePermission(permission: string): IRequestHandlerBuilder {
  this.requiredPermission = permission;
  return this;
}

//The field with the owner of the rows ("user_id"): a role with the permission only for its own rows
//(scope "own") reads and changes only the rows whose field is the user
setOwnerField(field: string): IRequestHandlerBuilder {
  this.ownerField = field;
  return this;
}

//The route needs this many AI credits available for the user (or its organization), checked with
//the permission (402 otherwise). Nothing is required while the module credits is off
requireCredits(credits: number): IRequestHandlerBuilder {
  this.requiredCredits = credits;
  return this;
}

//2.1p.2: the route charges the price of the action [code] (declareCreditAction): reserved after the permission (402 without
//enough credits), charged when the answer is < 400, released otherwise. Free when the platform turned the action off
spendCredits(code: string): IRequestHandlerBuilder {
  this.creditAction = code;
  return this;
}

//The rows the route saves count against the limit [metric] of the plan ("orders_per_month"), checked after the permission: 402 or 429
//when they do not fit, and nothing is saved. What is not saved (an error, the rows of a list that failed) is given back
spendQuota(metric: string): IRequestHandlerBuilder {
  this.spentQuota = metric;
  return this;
}

//The rows the route deletes give their place back to the limit [metric] of the plan: for a limit of what exists ("brands"), never for
//one of a period ("orders_per_month")
returnQuota(metric: string): IRequestHandlerBuilder {
  this.returnedQuota = metric;
  return this;
}



//The list of the route answers ?sort=&order=&q= and the simple filters of [spec] (see tenshi/generics/ListQuery.ts):
//use defineListSpec() to make it. Without it the route ignores those parameters, as in 2.0.
setListQuery(spec: ListSpec): IRequestHandlerBuilder {
  this.listSpec = spec;
  return this;
}

//Return an object of request handler. While the OpenAPI generator probes the route (tenshi/openapi)
//it stops here, with what the route declared, before anything else runs
build(): RequestHandler {
  const handler = new RequestHandler(this.res, this.req,
                            this.method, this.module, 
                            this.adapter, 
                            this.requireValidateRole, 
                            this.requireLogicalRemove,
                            this.regexValidatorList,
                            this.requiredFieldsList,
                            this.filters,
                            this.codeMessageResponse,
                            this.requireIdFromQueryParam,
                            this.dynamicRoleList,
                            this.transactionalOptions,
                            this.requiredPermission,
                            this.ownerField,
                            this.requiredCredits,
                            this.listSpec,
                            this.requiredFieldNames);
  handler.setCreditAction(this.creditAction);
  handler.setQuotas(this.spentQuota, this.returnedQuota);
  stopProbe(handler);
  return handler;
}
}