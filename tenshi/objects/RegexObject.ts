/*
    The shape of an entry of regex.json: a pattern, its message and, optionally, the flags of the
    pattern ("u" makes \p{L} and friends work).
*/
//Status response object
interface RegexObject {
    message: string;
    regex: string;
    flags?: string;
    /** Optional limits of the length that the OpenAPI contract shows next to the pattern (clients validate before sending) */
    minLength?: number;
    maxLength?: number;
}

/** The RegExp of an entry of regex.json (with its flags, when it has them). */
export function toRegExp(rule: RegexObject): RegExp {
    return new RegExp(rule.regex, rule.flags);
}

export default RegexObject;
