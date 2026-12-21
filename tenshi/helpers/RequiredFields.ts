import { Request } from "express";

/*
    The names of the fields that a route requires.

    setRequiredFiles(values, names) takes the VALUES of the required fields (req.body.email...) and, so that the answer
    can say which one is missing (data.errors: [{ field, code: "required" }]), their names. For the usual list
    function `(req) => [req.body.email, req.body.password]`, requiredNamesOf(list) reads the names from the function:
    it runs it once over a made-up request whose every field answers its own name.
*/
export function requiredNamesOf(list: (req: Request) => unknown[]): string[] {
    const names = new Proxy({}, { get: (_target, key) => (typeof key === "string" ? key : "") });
    const probe = { body: names, query: names, params: names, headers: names } as unknown as Request;
    return list(probe).map(value => (typeof value === "string" ? value : ""));
}

/**
 * The same required fields for a route that EDITS: a field that is not sent keeps its value, and one sent empty is refused like when
 * creating (`required`), so a name or a subject never ends up blank. Pass it to setRequiredFiles with requiredNamesOf(list).
 */
export function requiredOnEdit(list: (req: Request) => unknown[], req: Request): string[] {
    const isEmpty = (value: unknown) => value === null || (typeof value === "string" && value.trim() === "");
    return list(req).map(value => (isEmpty(value) ? "" : "kept"));
}
