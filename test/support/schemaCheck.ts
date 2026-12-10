import fs from 'fs';
import path from 'path';

/*
    A small validator of JSON schemas of openapi.json (no dependency): $ref, type (one or a list,
    "null" included), nullable, anyOf, properties, items, required, enum. It is enough to catch a field
    that the contract types as boolean and the API answers as 0 / 1.
*/

const document: any = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../openapi.json'), 'utf8'));

function resolve(schema: any): any {
    let current = schema;
    while (current && current.$ref) {
        current = current.$ref.replace('#/', '').split('/').reduce((node: any, key: string) => node?.[key], document);
    }
    return current;
}

export function problemsOf(value: unknown, schema: any, where = '$'): string[] {
    const node = resolve(schema);
    if (!node || typeof node !== 'object') return [];
    if (Array.isArray(node.anyOf)) {
        const attempts: string[][] = node.anyOf.map((branch: any) => problemsOf(value, branch, where));
        return attempts.some(found => found.length === 0) ? [] : attempts.flat();
    }
    if (value === null) {
        const types = Array.isArray(node.type) ? node.type : [node.type];
        return node.nullable === true || types.includes('null') || node.type === undefined ? [] : [`${where}: null but the contract says ${types.join('|')}`];
    }
    const types: string[] = node.type === undefined ? [] : (Array.isArray(node.type) ? node.type : [node.type]);
    if (types.length > 0) {
        const actual = Array.isArray(value) ? 'array' : typeof value;
        const fits = types.some(type =>
            type === actual || (type === 'integer' && Number.isInteger(value)) || (type === 'number' && actual === 'number'));
        if (!fits) return [`${where}: ${JSON.stringify(value)} is ${actual}, the contract says ${types.join('|')}`];
    }
    if (node.enum && !node.enum.includes(value)) return [`${where}: ${JSON.stringify(value)} is not in the enum`];
    const problems: string[] = [];
    if (Array.isArray(value) && node.items) value.forEach((item, index) => problems.push(...problemsOf(item, node.items, `${where}[${index}]`)));
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const key of node.required ?? []) if (!(key in (value as object))) problems.push(`${where}.${key}: required and missing`);
        for (const [key, child] of Object.entries(node.properties ?? {})) {
            if (key in (value as object)) problems.push(...problemsOf((value as any)[key], child, `${where}.${key}`));
        }
    }
    return problems;
}

/** The problems of the body of an answer against the schema of that path, method and status of openapi.json. */
export function responseProblems(body: unknown, pathName: string, method: string, status = '200'): string[] {
    const schema = document.paths?.[pathName]?.[method]?.responses?.[status]?.content?.['application/json']?.schema;
    if (!schema) return [`openapi.json has no schema for ${method.toUpperCase()} ${pathName} ${status}`];
    const problems = problemsOf(body, schema);
    // The pagination block of a list is in the answer and in the contract, or in neither
    const answered = (body as any)?.pagination !== undefined;
    if (answered !== (schema.properties?.pagination !== undefined)) problems.push(`$.pagination: ${answered ? 'answered, and the contract does not say it' : 'the contract says it and the answer has none'}`);
    return problems;
}
