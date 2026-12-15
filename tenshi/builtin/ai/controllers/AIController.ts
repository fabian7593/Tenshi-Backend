import { Request, Response } from "express";
import { config } from "@TenshiJS/index";
import { GenericController, RequestHandler, JWTObject } from "@TenshiJS/modules/index";
import HttpAction from "@TenshiJS/helpers/HttpAction";
import GenericService from "@TenshiJS/generics/Services/GenericService";
import { isSuperAdminRole } from "@TenshiJS/generics/Validation/GenericValidation";
import { ConstFunctions, ConstHTTPRequest, ConstMessagesJson } from "@TenshiJS/consts/Const";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { AIError } from "@TenshiJS/ai/AIErrors";
import { AiConversation } from "@TenshiJS/ai/entities/AiConversation";
import { AIViewer } from "@TenshiJS/ai/memory/ConversationStore";
import {
    readAttachmentInput, readChatInput, readContinueInput, readRegenerateInput, readConversationTitle, readEmbedInput, readFeedbackInput, readFeedbackListQuery, readFeedbackSummaryQuery,
    readFormCompleteInput, readInstructionsInput, readNewConversationTitle, readSearchQuery, readRunStartInput, readShareInput, readUsageSummaryQuery, requiredText, ChatInput, readTier,
    readRulesInput, readStoppedQuery,
} from "@TenshiJS/builtin/ai/dtos/AIRequestDTO";
import { AIFeedbackService } from "@TenshiJS/builtin/ai/services/AIFeedbackService";
import { AIShareService } from "@TenshiJS/builtin/ai/services/AIShareService";
import { AIInstructionsService } from "@TenshiJS/builtin/ai/services/AIInstructionsService";
import { AIFormService } from "@TenshiJS/builtin/ai/services/AIFormService";
import { AISearchService } from "@TenshiJS/builtin/ai/services/AISearchService";
import { attachmentToResponse } from "@TenshiJS/builtin/ai/dtos/AIResponseDTO";
import { AIAttachmentsService } from "@TenshiJS/builtin/ai/services/AIAttachmentsService";
import { recordAudit } from "@TenshiJS/audit/AuditRecorder";
import { textQuery } from "@TenshiJS/helpers/RequestParams";
import { AIChatService } from "@TenshiJS/builtin/ai/services/AIChatService";
import { AIBasicService } from "@TenshiJS/builtin/ai/services/AIBasicService";
import { AIRunService } from "@TenshiJS/builtin/ai/services/AIRunService";
import { AIRecordsService, UsageReader } from "@TenshiJS/builtin/ai/services/AIRecordsService";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { AI_USAGE_ORGANIZATION_PERMISSION } from "@TenshiJS/builtin/ai/utils/AIPermissions";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";
import { answerRuleErrorOrGeneral } from "@TenshiJS/errors/answerRuleError";
import { AI_RULES } from "@TenshiJS/builtin/ai/utils/AIErrorRules";
import { featuresOf } from "@TenshiJS/ai/AIFeatures";
import { AI_WEB_SEARCH_ACTION, aiKnowledgeService, readKnowledgePolicy } from "@TenshiJS/builtin/ai/services/AIKnowledgeService";
import { aiRulesService } from "@TenshiJS/builtin/ai/services/AIRulesService";
import { languageOfUser } from "@TenshiJS/i18n/PersonLanguage";
import { answerInsufficientCredits, isCreditRefusal, releaseCreditSpend, startCreditSpend } from "@TenshiJS/credits/SpendCredits";

/*
    The controller of the AI sample module. Like every Tenshi controller it lets GenericService
    validate first (the role of the token for the module "AI", the required fields, page and size),
    and then runs the work of the module service inside the callback:

        route → AIController → GenericService (role, fields) → AI*Service → tenshi/ai (AIClient → provider)

    Every answer is the standard envelope of HttpAction; errors go through answerAIError (the right
    HTTP status for each AIError code, the provider detail only in the log).
*/

/** Message keys of the answers (src/data/json/messages.json; the ones of the runs are of Tenshi). */
const AI_SUCCESS = "AI_SUCCESS";
const { AI_RUN_STARTED, AI_RUN_CONTINUED, AI_RUN_CLOSED, AI_RUN_CANCELED, AI_RUN_CANCEL_REQUESTED, AI_RUN_RETRIED } = ConstMessagesJson;

/** What a route that wrote its answer as a stream returns (nothing more is sent). */
const STREAMED = Symbol("streamed");

/** The user of the token as the AI layer sees it. */
function viewerOf(jwtData: JWTObject | null): AIViewer {
    if (!jwtData || jwtData.id === undefined || jwtData.id === null) {
        // The routes validate roles, so a request without JWT never gets here: refuse anyway
        throw new AIRequestError("UNAUTHORIZED", "A valid session is required");
    }
    return { userId: String(jwtData.id), isAdmin: isSuperAdminRole(jwtData.role), role: jwtData.role ?? null };
}

/** Who reads the usage: the user of the token, its active organization and what it may see of it. */
async function usageReaderOf(jwtData: JWTObject | null): Promise<UsageReader> {
    const viewer = viewerOf(jwtData);
    const organizationId = currentOrganizationId();
    const canReadOrganization = organizationId !== null
        && (await getPermissionService().check(viewer.role, AI_USAGE_ORGANIZATION_PERMISSION, organizationId)).allowed;
    return { userId: viewer.userId, isPlatform: viewer.isAdmin, organizationId, canReadOrganization };
}

/** 3.1.10: the :messageId of the path (one that is not a whole number is not found). */
/** 3.1.21: a question the rules stopped before the model never searched the web: its reserved credits are released. */
function releaseUnusedWeb(res: Response, answer: { stopped?: { stage: string } | null }): void {
    if (answer.stopped?.stage === "question") releaseCreditSpend(res);
}

function messageIdOf(reqHandler: RequestHandler): number {
    const id = Number(reqHandler.getRequest().params.messageId);
    if (!Number.isInteger(id) || id < 1) throw AIRequestError.notFound("Message");
    return id;
}

/** 3.1.9: the :attachmentId of the path (one that is not a whole number is not found). */
function attachmentIdOf(reqHandler: RequestHandler): number {
    const id = Number(reqHandler.getRequest().params.attachmentId);
    if (!Number.isInteger(id) || id < 1) throw AIRequestError.notFound("Attachment");
    return id;
}

export default class AIController extends GenericController {
    private readonly chatService = new AIChatService();
    private readonly basicService = new AIBasicService();
    private readonly runService = new AIRunService();
    private readonly recordsService = new AIRecordsService();
    private readonly attachmentsService = new AIAttachmentsService();
    private readonly feedbackService = new AIFeedbackService();
    private readonly shareService = new AIShareService();
    private readonly instructionsService = new AIInstructionsService();
    private readonly formService = new AIFormService();
    private readonly searchService = new AISearchService();

    constructor() {
        super(AiConversation);
    }

    /** Runs [work] and answers its data, or the error the right way. */
    private async answer(reqHandler: RequestHandler, httpExec: HttpAction, jwtData: JWTObject | null,
                         work: (viewer: AIViewer) => Promise<unknown>, message: string = AI_SUCCESS) {
        try {
            const data = await work(viewerOf(jwtData));
            return httpExec.successAction(data, message);
        } catch (error) {
            return answerRuleErrorOrGeneral(httpExec, error, AI_RULES, { method: reqHandler.getMethod(), controller: this.getControllerName(), userId: jwtData ? String(jwtData.id) : null });
        }
    }

    /** GET /ai/features: 3.1.14, the pieces of the AI the owner finds (on, off, not_in_plan) */
    async features(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.GET_ALL, viewer => featuresOf(viewer.userId));
    }

    /** GET /ai/tiers: 3.1.4, the levels of AI the plan of the owner may use now */
    async tiers(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.GET_ALL, viewer => this.chatService.tiers(viewer));
    }

    /** POST /ai/chat { message, conversation_id?, stream?, tier? } */
    async chat(reqHandler: RequestHandler): Promise<any> {
        return this.chatWith(reqHandler, request => readChatInput(request.body, config.AI));
    }

    /** POST /ai/conversations/:id/regenerate { stream?, tier?, sources? }: 3.1.15, "Another answer" to the last question */
    async regenerate(reqHandler: RequestHandler): Promise<any> {
        return this.chatWith(reqHandler, request => readRegenerateInput(request.body, String(request.params.id ?? "")));
    }

    /** A chat answer (JSON, or live with stream) for the input [read] takes from the request. */
    private async chatWith(reqHandler: RequestHandler, read: (request: Request) => ChatInput): Promise<any> {
        return this.getService().insertService(reqHandler, async (jwtData, httpExec) => {
            let input: ChatInput;
            try {
                input = read(reqHandler.getRequest());
                // 3.1.19: what the question uses is decided first, and a search of the web is reserved now (402 without credits)
                input = await this.withKnowledge(reqHandler, viewerOf(jwtData), input);
            } catch (error) {
                if (isCreditRefusal(error)) return answerInsufficientCredits(httpExec, AI_WEB_SEARCH_ACTION.code, error);
                return answerRuleErrorOrGeneral(httpExec, error, AI_RULES, { method: reqHandler.getMethod(), controller: this.getControllerName(), userId: null });
            }
            if (input.stream) {
                return this.streamChat(reqHandler, httpExec, jwtData, input);
            }
            return this.answer(reqHandler, httpExec, jwtData, async viewer => {
                const answer = await this.chatService.send(viewer, input);
                releaseUnusedWeb(reqHandler.getResponse(), answer);
                return answer;
            });
        });
    }

    /**
     * 3.1.19: [input] with what it uses (the policy of the space and the choice of the person: 403 against a lock, 400 with
     * nothing left) and, when it searches the web, the credits of the action ai.web_search reserved for the owner: charged
     * when the route answers well, released when it fails.
     */
    private async withKnowledge(reqHandler: RequestHandler, viewer: AIViewer, input: ChatInput): Promise<ChatInput> {
        const knowledge = await aiKnowledgeService().resolve(viewer, input.use);
        let webCredits = 0;
        if (knowledge.web) {
            const res: Response = reqHandler.getResponse();
            if (await startCreditSpend(res, viewer.userId, AI_WEB_SEARCH_ACTION.code) === "reserved") webCredits = Number(res.locals.creditSpend?.credits ?? 0);
        }
        return { ...input, knowledge, webCredits };
    }

    /**
     * The chat answer as Server-Sent Events: "start" with the conversation_id, "delta" events with pieces of
     * text, then one "done" event with the same data as the JSON answer (or one "error" event). The headers are sent with
     * the first piece, so an error before it (a conversation that does not exist) is a normal JSON answer.
     * 3.1.6, "Stop": the client closes the connection (it aborts its fetch). The model stops, what was
     * generated is saved (finish_reason "stopped") and only that is charged.
     */
    private async streamChat(reqHandler: RequestHandler, httpExec: HttpAction, jwtData: JWTObject | null, input: ChatInput) {
        const res: Response = reqHandler.getResponse();
        const stop = new AbortController();
        // "close" also comes after a normal end: only a connection closed before it stops the answer
        res.on("close", () => {
            if (!res.writableEnded) stop.abort();
        });
        const send = (event: string, data: unknown) => {
            if (stop.signal.aborted || res.writableEnded) return;
            if (!res.headersSent) {
                res.status(200);
                res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
                res.setHeader("Cache-Control", "no-cache");
                res.setHeader("X-Accel-Buffering", "no");
            }
            res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };
        try {
            let started = false;
            // "start" (the conversation) goes with the first piece: an error before it is still a normal JSON answer
            const answer = await this.chatService.sendStream(viewerOf(jwtData), input, (text, conversationId) => {
                if (!started) {
                    started = true;
                    send("start", { conversation_id: conversationId });
                }
                send("delta", { text });
            }, stop.signal);
            if (stop.signal.aborted) return;
            releaseUnusedWeb(res, answer);
            send("done", answer);
            res.end();
        } catch (error) {
            if (!res.headersSent) {
                return answerRuleErrorOrGeneral(httpExec, error, AI_RULES, { method: reqHandler.getMethod(), controller: this.getControllerName(), userId: jwtData ? String(jwtData.id) : null });
            }
            send("error", { message: error instanceof AIError || error instanceof AIRequestError ? error.message : "The AI answer failed" });
            res.end();
        }
    }

    /** POST /ai/structured { text } → a task validated against TASK_SCHEMA */
    async structured(reqHandler: RequestHandler): Promise<any> {
        return this.getService().insertService(reqHandler, async (jwtData, httpExec) =>
            this.answer(reqHandler, httpExec, jwtData, viewer =>
                this.basicService.extractTask(viewer, requiredText(reqHandler.getRequest().body, "text", config.AI.LIMITS.MAX_INPUT_CHARS))));
    }

    /** POST /ai/embed { texts: [...] } */
    async embed(reqHandler: RequestHandler): Promise<any> {
        return this.getService().insertService(reqHandler, async (jwtData, httpExec) =>
            this.answer(reqHandler, httpExec, jwtData, viewer =>
                this.basicService.embed(viewer, readEmbedInput(reqHandler.getRequest().body, config.AI).texts)));
    }

    //*************************************** */
    //   The runs of agents (jobs of the durable queue)
    //*************************************** */

    /** POST /ai/runs { agent, input, conversation_id? }: a new run, queued (follow it with GET /ai/runs/:id/events) */
    async startRun(reqHandler: RequestHandler): Promise<any> {
        return this.getService().insertService(reqHandler, async (jwtData, httpExec) =>
            this.answer(reqHandler, httpExec, jwtData, viewer =>
                this.runService.start(viewer, readRunStartInput(reqHandler.getRequest().body, config.AI.AGENTS), eventContextOf(reqHandler.getResponse())),
                AI_RUN_STARTED));
    }

    /** GET /ai/runs?page=&size=&status= (own runs; the super admin sees every run) */
    async listRuns(reqHandler: RequestHandler): Promise<any> {
        return this.getService().getAllService(reqHandler, async (jwtData, httpExec, page, size) => {
            try {
                const status = reqHandler.getRequest().query.status;
                const result = await this.runService.page(viewerOf(jwtData), page, size, typeof status === "string" && status !== "" ? status : null);
                return httpExec.successAction(result.data, AI_SUCCESS, result.pagination);
            } catch (error) {
                return answerRuleErrorOrGeneral(httpExec, error, AI_RULES, { method: reqHandler.getMethod(), controller: this.getControllerName(), userId: jwtData ? String(jwtData.id) : null });
            }
        });
    }

    /** GET /ai/runs/:id: the state of the run and its steps (the owner, or the super admin) */
    async getRun(reqHandler: RequestHandler): Promise<any> {
        return this.byId(reqHandler, (viewer, id) => this.runService.find(viewer, id));
    }

    /** POST /ai/runs/:id/continue { approve?, answer? }: a paused run goes on from its last step */
    async continueRun(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.UPDATE, (viewer, id) =>
            this.runService.continue(viewer, id, readContinueInput(reqHandler.getRequest().body, config.AI.AGENTS.MAX_CREDITS), eventContextOf(reqHandler.getResponse())), AI_RUN_CONTINUED);
    }

    /** 3.1.22: POST /ai/runs/:id/retry: a failed run is queued again (what it did is not done nor charged again) */
    async retryRun(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.UPDATE, (viewer, id) =>
            this.runService.retry(viewer, id, eventContextOf(reqHandler.getResponse())), AI_RUN_RETRIED);
    }

    /** 3.1.22: GET /ai/agents: the agents of the catalog the person may start, in their language */
    async listAgents(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.GET_ALL, async viewer => this.runService.catalog(viewer, await languageOfUser(viewer.userId)));
    }

    /** POST /ai/runs/:id/close: a paused run ends with its partial result */
    async closeRun(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.UPDATE, (viewer, id) =>
            this.runService.close(viewer, id, eventContextOf(reqHandler.getResponse())), AI_RUN_CLOSED);
    }

    /** POST /ai/runs/:id/cancel: the run ends with its partial result (a running one at its next step) */
    async cancelRun(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.UPDATE, (viewer, id) =>
            this.runService.cancel(viewer, id, eventContextOf(reqHandler.getResponse())),
            (run: any) => (run?.status === "completed" ? AI_RUN_CANCELED : AI_RUN_CANCEL_REQUESTED));
    }

    /**
     * GET /ai/runs/:id/events?after=<step>: the progress of the run as Server-Sent Events ("step"
     * for each step, then "pause", "done" or "error", and the stream ends). A run that does not
     * exist for the user is a normal JSON 404 (the headers of the stream are sent after that check).
     */
    async runEvents(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.GET_BY_ID, async (viewer, id) => {
            await this.runService.find(viewer, id);
            const res: Response = reqHandler.getResponse();
            const after = Number(reqHandler.getRequest().query.after);
            let closed = false;
            reqHandler.getRequest().on("close", () => { closed = true; });
            res.status(200);
            res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
            res.setHeader("Cache-Control", "no-cache");
            res.setHeader("X-Accel-Buffering", "no");
            res.flushHeaders?.();
            try {
                await this.runService.follow(viewer, id, Number.isInteger(after) ? after : -1, {
                    send: (event, data, eventId) => { res.write(`${eventId !== undefined ? `id: ${eventId}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); },
                    comment: (text) => { res.write(`: ${text}\n\n`); },
                    closed: () => closed || res.writableEnded,
                });
            } finally {
                // The stream always ends (follow() writes its own "error" event)
                res.end();
            }
            return STREAMED;
        }, AI_SUCCESS);
    }

    /** GET /ai/search?q=&limit= (3.1.13: the sources and the conversations I may read that are about q) */
    async search(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.GET_ALL, viewer =>
            this.searchService.search(viewer, readSearchQuery(reqHandler.getRequest().query)), ConstHTTPRequest.GET_ALL_SUCCESS);
    }

    /** GET /ai/forms (3.1.12: the forms I may fill with AI) */
    async forms(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.GET_ALL, viewer => this.formService.list(viewer), ConstHTTPRequest.GET_ALL_SUCCESS);
    }

    /** POST /ai/forms/:id/complete { description, values?, tier? } (3.1.12: a proposal for the form; never saves) */
    async completeForm(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.CREATE, (viewer, id) =>
            this.formService.complete(viewer, id, readFormCompleteInput(reqHandler.getRequest().body)), AI_SUCCESS);
    }

    /** GET /ai/conversations/shared?page=&size= (3.1.11: the conversations of others shared with me) */
    async sharedConversations(reqHandler: RequestHandler): Promise<any> {
        return this.getService().getAllService(reqHandler, async (jwtData, httpExec, page, size) => {
            try {
                const result = await this.shareService.sharedWithMe(viewerOf(jwtData), page, size);
                return httpExec.successAction(result.data, AI_SUCCESS, result.pagination);
            } catch (error) {
                return answerRuleErrorOrGeneral(httpExec, error, AI_RULES, { method: reqHandler.getMethod(), controller: this.getControllerName(), userId: jwtData ? String(jwtData.id) : null });
            }
        });
    }

    /** GET /ai/conversations/:id/share (3.1.11: who reads my conversation; only its owner) */
    async getShare(reqHandler: RequestHandler): Promise<any> {
        return this.byId(reqHandler, (viewer, id) => this.shareService.state(viewer, id));
    }

    /** PUT /ai/conversations/:id/share { audience, user_ids? } (3.1.11: only its owner; audited when it changes) */
    async putShare(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.UPDATE, async (viewer, id) => {
            const result = await this.shareService.share(viewer, id, readShareInput(reqHandler.getRequest().body));
            if (result.changed) {
                await recordAudit({
                    action: "ai_conversation.shared", entity: "ai_conversation", entityId: id,
                    changes: { audience: result.audience, people: result.people.map(person => person.id) },
                    context: eventContextOf(reqHandler.getResponse()),
                });
            }
            return result;
        }, ConstHTTPRequest.UPDATE_SUCCESS);
    }

    /** GET /ai/instructions (3.1.17: the instructions the chat follows for me here, and the tokens they add) */
    async getInstructions(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.GET_ALL, viewer => this.instructionsService.view(viewer));
    }

    /** PUT /ai/instructions { scope, text, shared_with_clients? } (3.1.17: those of the space are audited when they change) */
    async putInstructions(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.UPDATE, async viewer => {
            const input = readInstructionsInput(reqHandler.getRequest().body);
            const result = await this.instructionsService.update(viewer, input);
            if (input.scope === "space" && result.changed) {
                await recordAudit({
                    action: "ai_instructions.updated", entity: "organization", entityId: currentOrganizationId(),
                    // The length, not the text: the audit says that they changed, the screen says what they are
                    changes: { chars: input.text.length, shared_with_clients: result.space?.shared_with_clients ?? null },
                    context: eventContextOf(reqHandler.getResponse()),
                });
            }
            return result;
        }, ConstHTTPRequest.UPDATE_SUCCESS);
    }

    /** GET /ai/knowledge (3.1.19: what the AI may use here, and what each kind is for me) */
    async getKnowledge(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.GET_ALL, viewer => aiKnowledgeService().view(viewer));
    }

    /** PUT /ai/knowledge { sources, general, web } (3.1.19: the policy of the space, audited when it changes) */
    async putKnowledge(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.UPDATE, async viewer => {
            const policy = readKnowledgePolicy(reqHandler.getRequest().body);
            const result = await aiKnowledgeService().update(viewer, policy);
            if (result.changed) {
                await recordAudit({
                    action: "ai_knowledge.updated", entity: "organization", entityId: currentOrganizationId(),
                    changes: Object.fromEntries(Object.entries(policy).map(([kind, rule]) => [kind, `${rule.mode}${rule.mode === "choice" ? (rule.default ? ":on" : ":off") : ""}`])),
                    context: eventContextOf(reqHandler.getResponse()),
                });
            }
            return result;
        }, ConstHTTPRequest.UPDATE_SUCCESS);
    }

    /** GET /ai/rules (3.1.21: the rules of the AI here, the shared ones and the floor of the platform) */
    async getRules(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.GET_ALL, async viewer => aiRulesService().view(viewer, await languageOfUser(viewer.userId)));
    }

    /** PUT /ai/rules { business, competitors, ... } (3.1.21: the rules of the space, audited when they change) */
    async putRules(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.UPDATE, async viewer => {
            const input = readRulesInput(reqHandler.getRequest().body);
            const result = await aiRulesService().update(viewer, input, await languageOfUser(viewer.userId));
            if (result.changed) {
                const rules = input.rules;
                // Only the shape of the rules: their texts stay in the table
                await recordAudit({
                    action: "ai_rules.updated", entity: "organization", entityId: currentOrganizationId(),
                    changes: {
                        business: rules.business !== "", competitors: rules.competitors.length, speak_well: rules.speakWell,
                        forbidden_topics: rules.forbiddenTopics.length, blocked_words: rules.blockedWords.length, no_promises: rules.noPromises,
                        harmful: rules.harmful, message: rules.message !== "",
                        ...(input.sharedWithClients !== null ? { shared_with_clients: input.sharedWithClients } : {}),
                    },
                    context: eventContextOf(reqHandler.getResponse()),
                });
            }
            return result;
        }, ConstHTTPRequest.UPDATE_SUCCESS);
    }

    /** GET /ai/rules/stopped?days=&limit=&offset= (3.1.21: the questions the rules stopped here, without their text) */
    async getStoppedQuestions(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.GET_ALL, viewer => {
            const query = readStoppedQuery(reqHandler.getRequest().query);
            return aiRulesService().stopped(viewer, query.days, query.limit, query.offset);
        });
    }

    /** POST /ai/conversations/:id/copy (3.1.11: go on in my own copy of a conversation mine or shared with me) */
    async copyConversation(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.CREATE, (viewer, id) => this.shareService.copy(viewer, id), ConstHTTPRequest.INSERT_SUCCESS);
    }

    /** 3.1.18: GET /ai/conversations/:id/context?tier= (only the owner) */
    async conversationContext(reqHandler: RequestHandler): Promise<any> {
        return this.byId(reqHandler, (viewer, id) => this.chatService.contextOf(viewer, id, readTier(reqHandler.getRequest().query)));
    }

    /** 3.1.18: POST /ai/conversations/:id/summarize { tier? } (only the owner) */
    async summarizeConversation(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.CREATE, (viewer, id) =>
            this.chatService.summarizeConversation(viewer, id, readTier(reqHandler.getRequest().body)));
    }

    /** GET /ai/conversations/:id (the owner, or the super admin; 3.1.11: or a person it is shared with, read only) */
    async getConversation(reqHandler: RequestHandler): Promise<any> {
        return this.byId(reqHandler, (viewer, id) => this.recordsService.conversation(viewer, id));
    }

    /** GET /ai/conversations?page=&size=&q= (3.1.7: my conversations, the last used first) */
    async listConversations(reqHandler: RequestHandler): Promise<any> {
        return this.getService().getAllService(reqHandler, async (jwtData, httpExec, page, size) => {
            try {
                const q = textQuery(reqHandler.getRequest().query.q, 200);
                const result = await this.recordsService.conversationPage(viewerOf(jwtData), page, size, q);
                return httpExec.successAction(result.data, AI_SUCCESS, result.pagination);
            } catch (error) {
                return answerRuleErrorOrGeneral(httpExec, error, AI_RULES, { method: reqHandler.getMethod(), controller: this.getControllerName(), userId: jwtData ? String(jwtData.id) : null });
            }
        });
    }

    /** PATCH /ai/conversations/:id { title } (3.1.7: only its owner) */
    async renameConversation(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.UPDATE,
            (viewer, id) => this.recordsService.renameConversation(viewer, id, readConversationTitle(reqHandler.getRequest().body)),
            ConstHTTPRequest.UPDATE_SUCCESS);
    }

    /** POST /ai/conversations { title? } (3.1.9: a new empty conversation, for a chat that starts with a file) */
    async createConversation(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.CREATE,
            viewer => this.attachmentsService.createConversation(viewer, readNewConversationTitle(reqHandler.getRequest().body)),
            ConstHTTPRequest.INSERT_SUCCESS);
    }

    /** GET /ai/conversations/:id/attachments (3.1.9: only its owner) */
    async listAttachments(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.GET_BY_ID, (viewer, id) => this.attachmentsService.list(viewer, id));
    }

    /** POST /ai/conversations/:id/attachments { source, text } | { extraction_id }, title? (3.1.9) */
    async addAttachment(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.CREATE,
            (viewer, id) => this.attachmentsService.add(viewer, id, readAttachmentInput(reqHandler.getRequest().body, config.AI)),
            ConstHTTPRequest.INSERT_SUCCESS);
    }

    /** DELETE /ai/conversations/:id/attachments/:attachmentId (3.1.9: for good) */
    async removeAttachment(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.DELETE,
            (viewer, id) => this.attachmentsService.remove(viewer, id, attachmentIdOf(reqHandler)), ConstHTTPRequest.DELETE_SUCCESS);
    }

    /** POST /ai/conversations/:id/attachments/:attachmentId/save (3.1.9: moves it to the sources of my space) */
    async saveAttachment(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.CREATE, async (viewer, id) => {
            const result = await this.attachmentsService.save(viewer, id, attachmentIdOf(reqHandler));
            const document = result.document;
            if (result.changed) {
                await recordAudit({
                    action: "rag_document.ingested", entity: "rag_document", entityId: String(document.id),
                    changes: { source: document.source, collection: document.collection, revision: document.revision, char_count: document.char_count,
                               from_conversation: id },
                    context: eventContextOf(reqHandler.getResponse()),
                });
            }
            return { ...attachmentToResponse(document), collection: document.collection, revision: document.revision, changed: result.changed };
        }, ConstHTTPRequest.INSERT_SUCCESS);
    }

    /** PUT /ai/conversations/:id/messages/:messageId/feedback { useful, reason?, comment? } (3.1.10: only the owner) */
    async putFeedback(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.UPDATE,
            (viewer, id) => this.feedbackService.put(viewer, id, messageIdOf(reqHandler), readFeedbackInput(reqHandler.getRequest().body, config.AI)),
            ConstHTTPRequest.UPDATE_SUCCESS);
    }

    /** DELETE /ai/conversations/:id/messages/:messageId/feedback (3.1.10: takes it back) */
    async deleteFeedback(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.UPDATE, (viewer, id) => this.feedbackService.take(viewer, id, messageIdOf(reqHandler)),
            ConstHTTPRequest.DELETE_SUCCESS);
    }

    /** GET /ai/feedback/options (3.1.10: the reasons of a "not useful" and the longest comment) */
    async feedbackOptions(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.GET_BY_ID, async () => this.feedbackService.options());
    }

    /** GET /ai/feedback/summary?scope=&group_by=&from=&to=&user_id=&prompt_key= (3.1.10: who reads what, as the usage) */
    async feedbackSummary(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.GET_ALL, async () => {
            const jwtData: JWTObject | null = reqHandler.getResponse().locals.jwtData ?? null;
            return this.feedbackService.summary(await usageReaderOf(jwtData), readFeedbackSummaryQuery(reqHandler.getRequest().query));
        });
    }

    /** GET /ai/feedback?page=&size=&useful=&reason=&prompt_key=&from=&to= (3.1.10: the platform reads the comments) */
    async feedbackList(reqHandler: RequestHandler): Promise<any> {
        return this.getService().getAllService(reqHandler, async (jwtData, httpExec, page, size) => {
            try {
                const query = readFeedbackListQuery(reqHandler.getRequest().query);
                const result = await this.feedbackService.page(await usageReaderOf(jwtData), query, page, size);
                return httpExec.successAction(result.data, AI_SUCCESS, result.pagination);
            } catch (error) {
                return answerRuleErrorOrGeneral(httpExec, error, AI_RULES, { method: reqHandler.getMethod(), controller: this.getControllerName(), userId: jwtData ? String(jwtData.id) : null });
            }
        });
    }

    /** DELETE /ai/conversations/:id (3.1.7: only its owner; for good, with its messages) */
    async deleteConversation(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.DELETE, (viewer, id) => this.recordsService.deleteConversation(viewer, id),
            ConstHTTPRequest.DELETE_SUCCESS);
    }

    /** GET /ai/usage?page=&size= (own rows; the super admin sees all, or one user with ?user_id=) */
    async usage(reqHandler: RequestHandler): Promise<any> {
        return this.getService().getAllService(reqHandler, async (jwtData, httpExec, page, size) => {
            try {
                const filter = reqHandler.getRequest().query.user_id;
                const result = await this.recordsService.usagePage(await usageReaderOf(jwtData), page, size, typeof filter === "string" && filter !== "" ? filter : null);
                return httpExec.successAction(result.data, AI_SUCCESS, result.pagination);
            } catch (error) {
                return answerRuleErrorOrGeneral(httpExec, error, AI_RULES, { method: reqHandler.getMethod(), controller: this.getControllerName(), userId: jwtData ? String(jwtData.id) : null });
            }
        });
    }

    /** GET /ai/margins (3.1.2: the platform; the value of a credit, the margin of each model and plan) */
    async margins(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.GET_ALL, async () => {
            const jwtData: JWTObject | null = reqHandler.getResponse().locals.jwtData ?? null;
            return this.recordsService.margins(await usageReaderOf(jwtData));
        });
    }

    /** GET /ai/usage/summary?scope=&group_by=&from=&to=&user_id= (see AIRecordsService for who reads what) */
    async usageSummary(reqHandler: RequestHandler): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.GET_ALL, async () => {
            const jwtData: JWTObject | null = reqHandler.getResponse().locals.jwtData ?? null;
            const query = readUsageSummaryQuery(reqHandler.getRequest().query);
            return this.recordsService.usageSummary(await usageReaderOf(jwtData), query);
        });
    }

    /** The GET-by-id routes: role GET_BY_ID of the module, then [work] with the :id of the path. */
    private async byId(reqHandler: RequestHandler, work: (viewer: AIViewer, id: string) => Promise<unknown>): Promise<any> {
        return this.withRole(reqHandler, ConstFunctions.GET_BY_ID, work);
    }

    /** The routes of one row: the role [action] of the module, then [work] with the :id of the path. */
    private async withRole(reqHandler: RequestHandler, action: string, work: (viewer: AIViewer, id: string) => Promise<unknown>,
                           message: string | ((data: unknown) => string) = AI_SUCCESS): Promise<any> {
        const httpExec: HttpAction = reqHandler.getResponse().locals.httpExec;
        const jwtData: JWTObject | null = reqHandler.getResponse().locals.jwtData ?? null;
        try {
            const service = this.getService() as unknown as GenericService;
            if (await service.validateRole(reqHandler, jwtData?.role, action, httpExec) !== true) {
                return;
            }
            const id = String(reqHandler.getRequest().params.id ?? "");
            try {
                const data = await work(viewerOf(jwtData), id);
                // The events of a run were already written as a stream
                if (data === STREAMED) return;
                return httpExec.successAction(data, typeof message === "function" ? message(data) : message);
            } catch (error) {
                return answerRuleErrorOrGeneral(httpExec, error, AI_RULES, { method: reqHandler.getMethod(), controller: this.getControllerName(), userId: jwtData ? String(jwtData.id) : null });
            }
        } catch (error) {
            return httpExec.generalError(error, reqHandler.getMethod(), this.getControllerName());
        }
    }
}
