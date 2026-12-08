import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import PromptController from "@TenshiJS/builtin/prompts/controllers/PromptController";

/** Permission module of the routes of the prompts: ai_prompt.get_all, ai_prompt.create... (the admin gets them). */
export const AI_PROMPT_MODULE = "AI_PROMPT";

/** What changes the version the calls use (publish, activate, roll back, A/B tests): its own permission. */
export const AI_PROMPT_PUBLISH_PERMISSION = "prompts.publish";

/**
 * The registry of versioned prompts (module prompts,; made with the generator of automation/,
 * then adapted: a published version is never edited, so there is no generic edit, delete nor bulk route).
 * Every route needs a JWT; every change is audited.
 *
 *   GET    /prompts                                  ?page=&size=                        (ai_prompt.get_all)
 *   POST   /prompts                                  { key, description? }               (ai_prompt.create)
 *   GET    /prompts/:key                             the prompt and its versions         (ai_prompt.get_by_id)
 *   PUT    /prompts/:key                             { description }                     (ai_prompt.update)
 *   POST   /prompts/:key/versions                    { template, model?, temperature?, output_schema?, notes? }: a draft  (ai_prompt.create)
 *   PUT    /prompts/:key/versions/:version           a draft only                        (ai_prompt.update)
 *   POST   /prompts/:key/versions/:version/archive                                       (ai_prompt.update)
 *   POST   /prompts/:key/versions/:version/publish   { activate? }                       (prompts.publish)
 *   POST   /prompts/:key/activate                    { version }                         (prompts.publish)
 *   POST   /prompts/:key/rollback                    back to the previous version        (prompts.publish)
 *   PUT    /prompts/:key/experiment                  { version, percent? | flag? }: A/B  (prompts.publish)
 *   DELETE /prompts/:key/experiment                                                      (prompts.publish)
 *   POST   /prompts/:key/render                      { variables?, version? }: the text, no model  (ai_prompt.get_by_id)
 */
class PromptRoutes extends GenericRoutes {

    constructor() {
        super(new PromptController(), "/prompts");
    }

    /** The request handler of a route of the module AI_PROMPT. */
    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).isValidateRole(AI_PROMPT_MODULE).build();
    }

    /** The request handler of a route that changes which version answers (the permission ai_prompt.publish). */
    private publisher(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).requirePermission(AI_PROMPT_PUBLISH_PERMISSION).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as PromptController;

        this.router.get(base, (req: Request, res: Response) => controller().list(this.handler(req, res, "getPrompts")));
        this.router.post(base, (req: Request, res: Response) => controller().create(this.handler(req, res, "insertPrompt")));
        this.router.get(`${base}/:key`, (req: Request, res: Response) => controller().get(this.handler(req, res, "getPrompt")));
        this.router.put(`${base}/:key`, (req: Request, res: Response) => controller().updateDescription(this.handler(req, res, "updatePrompt")));
        this.router.post(`${base}/:key/versions`, (req: Request, res: Response) => controller().addVersion(this.handler(req, res, "insertPromptVersion")));
        this.router.put(`${base}/:key/versions/:version`, (req: Request, res: Response) => controller().editDraft(this.handler(req, res, "updatePromptVersion")));
        this.router.post(`${base}/:key/versions/:version/archive`, (req: Request, res: Response) => controller().archive(this.handler(req, res, "archivePromptVersion")));
        this.router.post(`${base}/:key/versions/:version/publish`, (req: Request, res: Response) => controller().publish(this.publisher(req, res, "publishPromptVersion")));
        this.router.post(`${base}/:key/activate`, (req: Request, res: Response) => controller().activate(this.publisher(req, res, "activatePromptVersion")));
        this.router.post(`${base}/:key/rollback`, (req: Request, res: Response) => controller().rollback(this.publisher(req, res, "rollbackPrompt")));
        this.router.put(`${base}/:key/experiment`, (req: Request, res: Response) => controller().startExperiment(this.publisher(req, res, "startPromptExperiment")));
        this.router.delete(`${base}/:key/experiment`, (req: Request, res: Response) => controller().stopExperiment(this.publisher(req, res, "stopPromptExperiment")));
        this.router.post(`${base}/:key/render`, (req: Request, res: Response) => controller().render(this.handler(req, res, "renderPrompt")));

        const key = { type: "string", description: "The key of the prompt (lowercase words split by dots, e.g. support.reply)" };
        const versionBody = {
            template: { type: "string", description: "The text with {{variables}} (escaped: values of users) and {{{variables}}} (raw: values of the code)" },
            model: { type: "string", description: "The model it was written for (empty: the model of the AI profile of the call)" },
            temperature: { type: "number", minimum: 0, maximum: 2 },
            output_schema: { type: "object", description: "The JSON schema of the answer (structured output)" },
            notes: { type: "string" },
        };
        this.describe("get", base, { summary: "The prompts of the registry with their active, previous and A/B versions", query: { page: { type: "integer" }, size: { type: "integer" } } });
        this.describe("get", `${base}/:key`, { summary: "A prompt with all its versions (templates, states, who published them)" });
        this.describe("post", base, {
            summary: "A new prompt (a key without versions yet)",
            body: { type: "object", required: ["key"], properties: { key, description: { type: "string" } } },
            example: { key: "support.reply", description: "The answer of the support desk to a customer" },
        });
        this.describe("put", `${base}/:key`, { summary: "Changes the description of a prompt", body: { type: "object", properties: { description: { type: "string" } } } });
        this.describe("post", `${base}/:key/versions`, {
            summary: "A new draft of a prompt",
            description: "A template cannot hold a secret (a model can repeat its prompt). Publish the draft to use it.",
            body: { type: "object", required: ["template"], properties: versionBody },
            example: { template: "You answer the customers of {{{company}}}.\n<customer_message>\n{{message}}\n</customer_message>", temperature: 0.2, notes: "Shorter answers" },
        });
        this.describe("put", `${base}/:key/versions/:version`, {
            summary: "Changes a draft (a published version is never edited: 409)",
            body: { type: "object", properties: versionBody },
            example: { notes: "Reviewed" },
        });
        this.describe("post", `${base}/:key/versions/:version/archive`, { noBody: true, summary: "Archives a published version that is not in use" });
        this.describe("post", `${base}/:key/versions/:version/publish`, {
            summary: "Publishes a draft; by default it becomes the active version (the active one stays as the previous)",
            body: { type: "object", properties: { activate: { type: "boolean", description: "false: publish it without using it yet (for an A/B test)" } } },
            example: { activate: true },
        });
        this.describe("post", `${base}/:key/activate`, {
            summary: "Makes a published version the active one (it ends an A/B test)",
            body: { type: "object", required: ["version"], properties: { version: { type: "integer" } } },
            example: { version: 1 },
        });
        this.describe("post", `${base}/:key/rollback`, { noBody: true, summary: "Goes back to the previous version in one step (it ends an A/B test)" });
        this.describe("put", `${base}/:key/experiment`, {
            summary: "Starts an A/B test: a published version B for a percent of the users, or for the users of a feature flag",
            description: "The same user always gets the same version (a hash of the key and the user, like the feature flags).",
            body: { type: "object", required: ["version"], properties: {
                version: { type: "integer" }, percent: { type: "integer", minimum: 0, maximum: 100 },
                flag: { type: "string", description: "A feature flag of FEATURE_FLAGS (its users get the version B)" },
            } },
            example: { version: 2, percent: 20 },
        });
        this.describe("delete", `${base}/:key/experiment`, { summary: "Stops the A/B test: every call uses the active version" });
        this.describe("post", `${base}/:key/render`, {
            summary: "The text a version gives with some variables (no model is called)",
            body: { type: "object", properties: { variables: { type: "object" }, version: { type: "integer", description: "Default: the version the user would get" } } },
            example: { variables: { company: "ACME", message: "Where is my order?" } },
        });
    }
}

export default PromptRoutes;
