import { RequestError } from "@TenshiJS/errors/RequestError";

/** A request of the AI module that cannot be served as it is (see RequestError). */
export class AIRequestError extends RequestError {}
