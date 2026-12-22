import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import AiCreditRateDTO from "@TenshiJS/builtin/credits/dtos/AiCreditRateDTO";
import AiCreditRateController from "@TenshiJS/builtin/credits/controllers/AiCreditRateController";
import { AI_CREDIT_RATE_CREATE_BODY, AI_CREDIT_RATE_EDIT_BODY, AI_CREDIT_RATE_OPTIONS } from "@TenshiJS/builtin/credits/CreditSchemas";

/** Permission module of the admin routes of the rates: ai_credit_rate.get_all, ai_credit_rate.create... */
export const AI_CREDIT_RATE_MODULE = "AI_CREDIT_RATE";

/**
 * What the tokens of each model cost in credits (; made with the generator of automation/,
 * then adapted: no bulk routes, every change audited: ai_credit_rate.created, .updated, .deleted).
 * Credits per million tokens; "*" = any provider or model; "*" / "*" is the default (never deleted).
 *
 *   GET    /ai_credit_rate/get_all     every rate                                     (ai_credit_rate.get_all)
 *   GET    /ai_credit_rate/options     the providers and models to choose from        (ai_credit_rate.get_all)
 *   GET    /ai_credit_rate/get?id=     one rate                                       (ai_credit_rate.get_by_id)
 *   POST   /ai_credit_rate/add         { provider, model, input_per_million, output_per_million, cached_input_per_million? }  (ai_credit_rate.create)
 *   PUT    /ai_credit_rate/edit?id=    { input_per_million?, output_per_million?, cached_input_per_million? }  (ai_credit_rate.update)
 *   DELETE /ai_credit_rate/delete?id=  (ai_credit_rate.delete)
 */
class AiCreditRateRoutes extends GenericRoutes {

    constructor() {
        super(new AiCreditRateController(), "/ai_credit_rate");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setAdapter(new AiCreditRateDTO(req)).setMethod(method).isValidateRole(AI_CREDIT_RATE_MODULE).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as AiCreditRateController;

        this.router.get(`${base}/get_all`, (req: Request, res: Response) => controller().list(this.handler(req, res, "getAiCreditRates")));
        // Before /get: the editor chooses the provider and the model from lists, nobody types a code
        this.router.get(`${base}/options`, (req: Request, res: Response) => controller().options(this.handler(req, res, "getAiCreditRates")));
        this.describe("get", `${base}/options`, {
            summary: "The providers and models the editor of the rates offers",
            description: "Every provider Tenshi knows; for each one the models the AI profiles of this app use (configured: true) and the ones that "
                + "already have a rate. The configured ones go first. \"*\" (any provider or model) is not listed: the screen says it in words.",
            response: AI_CREDIT_RATE_OPTIONS,
            responseExample: { providers: [
                { provider: "ollama", configured: true, models: [{ model: "qwen2.5:7b-instruct", configured: true }, { model: "nomic-embed-text", configured: true }] },
                { provider: "anthropic", configured: false, models: [{ model: "claude-haiku-4-5", configured: false }] },
                { provider: "openai", configured: false, models: [] },
            ] },
        });
        this.router.get(`${base}/get`, (req: Request, res: Response) => controller().getOne(this.handler(req, res, "getAiCreditRateById")));
        this.router.post(`${base}/add`, (req: Request, res: Response) => controller().create(this.handler(req, res, "insertAiCreditRate")));
        this.router.put(`${base}/edit`, (req: Request, res: Response) => controller().update(this.handler(req, res, "updateAiCreditRate")));
        this.describe("post", `${base}/add`, {
            summary: "Set what a model costs in credits (per million tokens)", body: AI_CREDIT_RATE_CREATE_BODY,
            example: { provider: "openai", model: "gpt-4o-mini", input_per_million: 150, output_per_million: 600, cached_input_per_million: 75 },
        });
        this.describe("put", `${base}/edit`, { summary: "Change the rates of a model (its provider and model never change)", body: AI_CREDIT_RATE_EDIT_BODY, example: { input_per_million: 200, output_per_million: 800 } });
        this.router.delete(`${base}/delete`, (req: Request, res: Response) => controller().remove(this.handler(req, res, "deleteAiCreditRate")));
    }
}

export default AiCreditRateRoutes;
