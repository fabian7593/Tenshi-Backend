import { ConstStatusJson } from "@TenshiJS/consts/Const";

/**
 * A request of the AI module that cannot be served as it is (a missing or too long field, an id that
 * does not exist for this user). Its message is written for the client: it is answered as it is.
 */
export class AIRequestError extends Error {
    /** A status of statusResponse.json (VALIDATIONS = 400, NOT_FOUND = 404) */
    readonly status: string;

    constructor(status: string, message: string) {
        super(message);
        this.name = "AIRequestError";
        this.status = status;
    }

    static invalid(message: string): AIRequestError {
        return new AIRequestError(ConstStatusJson.VALIDATIONS, message);
    }

    static notFound(what: string): AIRequestError {
        return new AIRequestError(ConstStatusJson.NOT_FOUND, `${what} not found`);
    }
}
