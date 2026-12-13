import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable, dataOf } from "@TenshiJS/errors/answerRuleError";
import { RagError } from "@TenshiJS/ai/rag/RagService";
import { EmbeddingsError } from "@TenshiJS/embeddings/EmbeddingTypes";
import { RagRequestError } from "@TenshiJS/builtin/rag/dtos/RagDTO";
import { AI_RULES } from "@TenshiJS/builtin/ai/utils/AIErrorRules";

/*
    The statuses of the errors of the RAG routes: a bad request is 400, a missing document 404, a
    document that is not ready 409, the embeddings or the index not available 503. 3.1.8: changing the
    sources of a company without rag.manage is 403, and sharing from what is not an agency is 409. The errors of the
    AI layer (provider down, no credits, limits...) answer as in the AI routes.
*/
export const RAG_RULES: RuleTable[] = [
    { errorClass: RagRequestError, codes: {}, otherwise: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.VALIDATIONS, error.message, dataOf(error, null)) },
    {
        errorClass: RagError,
        codes: {
            NOT_FOUND: { status: ConstStatusJson.NOT_FOUND, key: ConstMessagesJson.RAG_NOT_FOUND },
            NOT_READY: ConstStatusJson.CONFLICT,
            FORBIDDEN: ConstStatusJson.FORBIDDEN,
            NOT_AGENCY: ConstStatusJson.CONFLICT,
        },
        otherwise: ConstStatusJson.SERVICE_UNAVAILABLE,
    },
    { errorClass: EmbeddingsError, codes: {}, otherwise: ConstStatusJson.SERVICE_UNAVAILABLE },
    ...AI_RULES,
];