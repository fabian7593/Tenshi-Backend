import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable, dataOf } from "@TenshiJS/errors/answerRuleError";
import { EmbeddingsError } from "@TenshiJS/embeddings/EmbeddingTypes";
import { RagRequestError } from "@TenshiJS/builtin/rag/dtos/RagDTO";
import { AI_RULES } from "@TenshiJS/builtin/ai/utils/AIErrorRules";

/*
    The statuses of the errors of the RAG routes: a bad request is 400, a missing document 404, a
    document that is not ready 409, the embeddings or the index not available 503. 3.1.8: changing the
    sources of a company without rag.manage is 403, and sharing from what is not an agency is 409; 3.1.9: a source past
    the limits of the plan is 402 (RAG_ERROR_RULE, shared with the chat). The errors of the AI layer (provider down, no
    credits, limits...) answer as in the AI routes.
*/
export const RAG_RULES: RuleTable[] = [
    { errorClass: RagRequestError, codes: {}, otherwise: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.VALIDATIONS, error.message, dataOf(error, null)) },
    { errorClass: EmbeddingsError, codes: {}, otherwise: ConstStatusJson.SERVICE_UNAVAILABLE },
    ...AI_RULES,
];