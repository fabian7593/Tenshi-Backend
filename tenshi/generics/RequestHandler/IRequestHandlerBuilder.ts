/*
    The contract of the builder that describes a route (method, validations, permission...).
*/
import { RequestHandler, IAdapterFromBody, FindManyOptions} from 'tenshi/generics/index';
import { TransactionalOptions } from 'tenshi/generics/RequestHandler/RequestHandler';
import type { ListSpec } from 'tenshi/generics/ListQuery';

export default interface IRequestHandlerBuilder {
    setMethod(method: string): IRequestHandlerBuilder;
    setCodeMessageResponse(codeMessage: string): IRequestHandlerBuilder;
    setAdapter(adapter: IAdapterFromBody): IRequestHandlerBuilder;
    setRegexValidation(regexValidatorList: [string, string][]): IRequestHandlerBuilder;
    setRequiredFiles(requiredFieldsList: Array<string>, requiredFieldNames?: Array<string> | null): IRequestHandlerBuilder;
    setFilters(filters: FindManyOptions): IRequestHandlerBuilder;
    isValidateRole(module: string): IRequestHandlerBuilder;
    setDynamicRoleValidationByEntityField(dynamicRoleList: Array<[string, string]>): IRequestHandlerBuilder;
    isLogicalDelete(): IRequestHandlerBuilder;
    isRequireIdFromQueryParams(isRequired : boolean): IRequestHandlerBuilder;
    transactional(options?: TransactionalOptions): IRequestHandlerBuilder;
    requirePermission(permission: string): IRequestHandlerBuilder;
    setOwnerField(field: string): IRequestHandlerBuilder;
    requireCredits(credits: number): IRequestHandlerBuilder;
    spendCredits(code: string): IRequestHandlerBuilder;
    spendQuota(metric: string): IRequestHandlerBuilder;
    returnQuota(metric: string): IRequestHandlerBuilder;
    setListQuery(spec: ListSpec): IRequestHandlerBuilder;
    build(): RequestHandler;
}