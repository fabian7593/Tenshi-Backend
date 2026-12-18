import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { AiPrompt } from "@TenshiJS/entity/AiPrompt";
import { ConstFunctions, ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import HttpAction from "@TenshiJS/helpers/HttpAction";
import { pageOf, paginationOf } from "@TenshiJS/helpers/RequestParams";
import { PromptError, PromptErrorCode } from "@TenshiJS/ai/prompts/PromptTemplate";
import { fieldErrorsData } from "@TenshiJS/errors/FieldErrors";
import { PromptAdminService } from "@TenshiJS/builtin/prompts/services/PromptAdminService";
import { promptDetailToResponse, promptToResponse, renderToResponse, versionToResponse } from "@TenshiJS/builtin/prompts/dtos/PromptDTO";
import {
    keyParam, readActivateFlag, readDescriptionBody, readExperimentBody, readPromptBody, readRenderBody, readVersionBody,
    readVersionBodyNumber, versionParam,
} from "@TenshiJS/builtin/prompts/validations/PromptValidations";

/** The status of the answer of each refusal of the registry. */
const STATUS_OF_PROMPT_ERROR: Record<PromptErrorCode, string> = {
    not_found: ConstStatusJson.NOT_FOUND,
    invalid: ConstStatusJson.VALIDATIONS,
    missing_variables: ConstStatusJson.VALIDATIONS,
    conflict: ConstStatusJson.CONFLICT,
    integrity: ConstStatusJson.CONFLICT,
};

/**
 * The admin routes of the registry of prompts (see PromptRoutes.ts). Made with the generator
 * of automation/ (AiPromptController), then adapted to actions: the rules are in PromptAdminService.
 */
export default class PromptController extends ActionController {

    constructor(private readonly admin: PromptAdminService = new PromptAdminService()) {
        super(AiPrompt);
    }

    /** GET /prompts?page=&size= */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ httpExec }) => {
            const { page, size } = pageOf(reqHandler.getRequest());
            const { rows, versions, total } = await this.admin.list(page, size);
            return httpExec.successAction(rows.map(row => promptToResponse(row, versions)), ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        });
    }

    /** GET /prompts/:key: the prompt with all its versions */
    async get(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ httpExec }) => {
            const { prompt, versions, names } = await this.admin.get(keyParam(reqHandler.getRequest()));
            return httpExec.successAction(promptDetailToResponse(prompt, versions, names), ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /** POST /prompts { key, description? } */
    async create(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ httpExec }) => {
            const prompt = await this.admin.create(readPromptBody(reqHandler.getRequest()), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(promptDetailToResponse(prompt, []), ConstMessagesJson.PROMPT_CREATED);
        });
    }

    /** PUT /prompts/:key { description } */
    async updateDescription(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const key = keyParam(reqHandler.getRequest());
            await this.admin.update(key, readDescriptionBody(reqHandler.getRequest()), eventContextOf(reqHandler.getResponse()));
            return this.detail(httpExec, key, ConstMessagesJson.PROMPT_UPDATED);
        });
    }

    /** POST /prompts/:key/versions { template, model?, temperature?, output_schema?, notes? }: a draft */
    async addVersion(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ httpExec }) => {
            const request = reqHandler.getRequest();
            const version = await this.admin.addVersion(keyParam(request), readVersionBody(request, false), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(versionToResponse(version), ConstMessagesJson.PROMPT_VERSION_CREATED);
        });
    }

    /** PUT /prompts/:key/versions/:version: only a draft */
    async editDraft(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const request = reqHandler.getRequest();
            const version = await this.admin.editDraft(keyParam(request), versionParam(request), readVersionBody(request, true), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(versionToResponse(version), ConstMessagesJson.PROMPT_VERSION_UPDATED);
        });
    }

    /** POST /prompts/:key/versions/:version/archive */
    async archive(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const request = reqHandler.getRequest();
            const key = keyParam(request);
            await this.admin.archive(key, versionParam(request), eventContextOf(reqHandler.getResponse()));
            return this.detail(httpExec, key, ConstMessagesJson.PROMPT_VERSION_ARCHIVED);
        });
    }

    /** POST /prompts/:key/versions/:version/publish { activate? } (prompts.publish) */
    async publish(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const request = reqHandler.getRequest();
            const key = keyParam(request);
            await this.admin.publish(key, versionParam(request), readActivateFlag(request), eventContextOf(reqHandler.getResponse()));
            return this.detail(httpExec, key, ConstMessagesJson.PROMPT_VERSION_PUBLISHED);
        });
    }

    /** POST /prompts/:key/activate { version } (prompts.publish) */
    async activate(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const request = reqHandler.getRequest();
            const key = keyParam(request);
            await this.admin.activate(key, readVersionBodyNumber(request), eventContextOf(reqHandler.getResponse()));
            return this.detail(httpExec, key, ConstMessagesJson.PROMPT_ACTIVATED);
        });
    }

    /** POST /prompts/:key/rollback (prompts.publish) */
    async rollback(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const key = keyParam(reqHandler.getRequest());
            await this.admin.rollback(key, eventContextOf(reqHandler.getResponse()));
            return this.detail(httpExec, key, ConstMessagesJson.PROMPT_ROLLED_BACK);
        });
    }

    /** PUT /prompts/:key/experiment { version, percent?, flag? } (prompts.publish) */
    async startExperiment(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const request = reqHandler.getRequest();
            const key = keyParam(request);
            await this.admin.startExperiment(key, readExperimentBody(request), eventContextOf(reqHandler.getResponse()));
            return this.detail(httpExec, key, ConstMessagesJson.PROMPT_EXPERIMENT_STARTED);
        });
    }

    /** DELETE /prompts/:key/experiment (prompts.publish) */
    async stopExperiment(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const key = keyParam(reqHandler.getRequest());
            await this.admin.stopExperiment(key, eventContextOf(reqHandler.getResponse()));
            return this.detail(httpExec, key, ConstMessagesJson.PROMPT_EXPERIMENT_STOPPED);
        });
    }

    /** POST /prompts/:key/render { variables?, version? }: the text the model would receive (no model is called) */
    async render(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ viewer, httpExec }) => {
            const request = reqHandler.getRequest();
            const { values, version } = readRenderBody(request);
            const rendered = await this.admin.render(keyParam(request), values, version, viewer.userId);
            return httpExec.successAction(renderToResponse(rendered), ConstMessagesJson.PROMPT_RENDERED);
        });
    }

    /** The prompt [key] with its versions as the answer of a change. */
    private async detail(httpExec: HttpAction, key: string, message: string): Promise<any> {
        const { prompt, versions, names } = await this.admin.get(key);
        return httpExec.successAction(promptDetailToResponse(prompt, versions, names), message);
    }

    protected answerError(reqHandler: RequestHandler, error: unknown): any {
        const httpExec = this.httpExec(reqHandler);
        if (error instanceof PromptError) {
            return error.code === "not_found"
                ? httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.PROMPT_NOT_FOUND)
                : httpExec.dynamicErrorMessageDirectly(STATUS_OF_PROMPT_ERROR[error.code], error.message, error.fieldErrors.length > 0 ? fieldErrorsData(error.fieldErrors) : null);
        }
        const userId = reqHandler.getResponse().locals.jwtData?.id;
        return httpExec.generalError(error, reqHandler.getMethod(), this.getControllerName(), userId === undefined ? null : String(userId));
    }
}
