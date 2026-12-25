import fs from 'fs';
import path from 'path';
import ts from 'typescript';

/*
    Test generator: npm run autotest <EntityName>
    Writes test/e2e/<Entity>.e2e.test.ts (the whole app in the process, with supertest, against the
    e2e database: like every e2e test of Tenshi). Postman is not written here: the collection is generated
    from the OpenAPI document (npm run postman). The generators are exported so they can be tested
    (test/e2e/AutomationGenerators.e2e.test.ts runs a generated test).

    Before running the generated test: the routes exist (npm run automation <EntityName>), the table
    exists (its migration) and the module declares the permissions of the routes (the super administrator has every
    permission without them).
*/

/** One field of the entity, as the tests fill it. */
export interface TestField {
    name: string;
    type: string;
    unique: boolean;
    nullable: boolean;
}

// Excluded fields for automatic generation (and the owner, set from the JWT)
const excludedFields = ["id", "created_date", "updated_date", "is_deleted", "user_id"];

/** The fields of [entityName] in [entityFilePath] that a request sends, with whether they are unique. */
export function extractTestFields(entityFilePath: string, entityName: string): TestField[] {
    const source = fs.readFileSync(entityFilePath, 'utf-8');
    const sourceFile = ts.createSourceFile(entityFilePath, source, ts.ScriptTarget.ES2015, true);

    const fields: TestField[] = [];
    ts.forEachChild(sourceFile, (node) => {
        if (ts.isClassDeclaration(node) && node.name?.escapedText === entityName) {
            const uniqueIndexes = (ts.getDecorators(node) ?? []).map(decorator => decorator.getText()).filter(text => /^@Index\(/.test(text) && /unique:\s*true/.test(text));
            node.members.forEach(member => {
                if (ts.isPropertyDeclaration(member) && member.name && ts.isIdentifier(member.name)) {
                    const fieldName = member.name.escapedText.toString();
                    const fieldType = member.type?.getText() || 'any';
                    const decorators = ts.getDecorators(member) ?? [];
                    const columnText = decorators.map(decorator => decorator.getText()).join(' ');
                    // A column the database writes (generatedType) is never sent. A unique value inside its owner is an index of the class.
                    if (/generatedType:/.test(columnText)) return;
                    const isUnique = uniqueIndexes.some(index => index.includes(`"${fieldName}"`)) || decorators.some(decorator =>
                        ts.isCallExpression(decorator.expression) && decorator.expression.expression.getText() === 'Unique') ||
                        /unique:\s*true/.test(columnText);
                    const isNullable = /\bnull\b/.test(fieldType) || /nullable:\s*true/.test(columnText) || member.questionToken !== undefined;
                    if (!excludedFields.includes(fieldName)) {
                        fields.push({ name: fieldName, type: fieldType, unique: isUnique, nullable: isNullable });
                    }
                }
            });
        }
    });
    return fields;
}

/** The code of a test value for [field] (a unique text changes on every call). */
export function testValueCode(field: TestField): string {
    const type = field.type.replace(/\s*\|\s*null/g, '').trim();
    switch (type) {
        case 'number':
            return '100';
        case 'boolean':
            return 'true';
        case 'Date':
            return 'new Date().toISOString()';
        case 'string':
            return field.unique ? `\`\${RUN}-${field.name}-\${++sequence}\`` : `"test ${field.name}"`;
        default:
            return 'null';
    }
}

/** Where the generated test imports from. */
export interface TestImports {
    /** default "@entity/<Entity>" */
    entityImport?: string;
    /** default "@modules/<entity>/routers/<Entity>Routes" */
    routesImport?: string;
}

/**
 * An e2e test of the routes of [entityName]: create, read, list, edit, delete and the bulk routes,
 * as the super administrator. It cleans the rows it created.
 */
export function generateE2eTestContent(entityName: string, fields: TestField[], imports: TestImports = {}): string {
    const lower = entityName.toLowerCase();
    const entityImport = imports.entityImport ?? `@entity/${entityName}`;
    const routesImport = imports.routesImport ?? `@modules/${lower}/routers/${entityName}Routes`;
    const body = (indent: string) => fields.map(field => `${indent}${field.name}: ${testValueCode(field)},`).join('\n');
    const firstText = fields.find(field => field.type.replace(/\s*\|\s*null/g, '').trim() === 'string' && !field.unique);
    const editedValue = firstText ? `{ ${firstText.name}: "edited ${firstText.name}" }` : '{}';
    return `import request from "supertest";
import { Express } from "express";
import { In } from "typeorm";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { createApp } from "@TenshiJS/app/App";
import { ${entityName} } from "${entityImport}";
import ${entityName}Routes from "${routesImport}";

/*
    Generated by npm run autotest ${entityName}: the routes of ${entityName} end to end, as the super
    administrator (SUPER_ADMIN of the configuration). Needs the table of ${entityName} (its migration)
    and the permissions of the module of the routes (not needed by the super administrator).
*/

const config = ConfigManager.getInstance().getConfig();
const RUN = \`gen\${Date.now().toString(36)}\`;
let sequence = 0;
const describeWithDatabase = process.env.TENSHI_TEST_DB_AVAILABLE === "1" ? describe : describe.skip;

describeWithDatabase("${entityName} endpoints (generated)", () => {
    let app: Express;
    let token = "";
    const createdIds: number[] = [];
    const api = () => request(app);
    const as = () => ({ authorization: \`Bearer \${token}\`, "x-api-key": config.SERVER.SECRET_API_KEY });
    const newBody = () => ({
${body('        ')}
    });

    beforeAll(async () => {
        app = await createApp({ entities: [${entityName}], routes: [new ${entityName}Routes()] });
        const login = await api().post("/auth/login").set("x-api-key", config.SERVER.SECRET_API_KEY)
            .send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD });
        token = login.body.data.access_token;
    });

    afterAll(async () => {
        // The rows of this run, deleted for real (the routes only mark them as deleted)
        if (createdIds.length > 0) {
            await (await Database.getInstance()).getRepository(${entityName}).delete({ id: In(createdIds) } as any);
        }
        await Database.closeConnection();
    });

    it("creates one", async () => {
        const response = await api().post("/${lower}/add").set(as()).send(newBody());
        expect(response.status).toBe(200);
        expect(response.body.data).toHaveProperty("id");
        createdIds.push(response.body.data.id);
    });

    it("reads it, lists it, and edits it", async () => {
        const id = createdIds[0];
        const one = await api().get("/${lower}/get").query({ id }).set(as());
        expect(one.status).toBe(200);
        expect(one.body.data.id).toBe(id);

        const all = await api().get("/${lower}/get_all").query({ page: 1, size: 10 }).set(as());
        expect(all.status).toBe(200);
        expect(Array.isArray(all.body.data)).toBe(true);

        const edited = await api().put("/${lower}/edit").query({ id }).set(as()).send(${editedValue});
        expect(edited.status).toBe(200);
        expect(edited.body.data.id).toBe(id);
    });

    it("creates, edits and deletes several at once", async () => {
        const added = await api().post("/${lower}/add_multiple").set(as()).send([newBody(), newBody()]);
        expect(added.status).toBe(200);
        const ids: number[] = (added.body.data.success ?? added.body.data ?? []).map((row: any) => row.id ?? row.data?.id).filter(Boolean);
        createdIds.push(...ids);
        expect(ids).toHaveLength(2);

        const byIds = await api().patch("/${lower}/edit_multiple_by_ids").set(as()).send({ ids, ...${editedValue} });
        expect(byIds.status).toBe(200);

        const removed = await api().post("/${lower}/delete_multiple").set(as()).send({ ids });
        expect(removed.status).toBe(200);
    });

    it("deletes one, and then it is not found", async () => {
        const id = createdIds[0];
        expect((await api().delete("/${lower}/delete").query({ id }).set(as())).status).toBe(200);
        expect((await api().get("/${lower}/get").query({ id }).set(as())).status).toBe(404);
    });

    it("refuses a request with an invalid token", async () => {
        const response = await api().get("/${lower}/get_all").set({ authorization: "Bearer not-a-token", "x-api-key": config.SERVER.SECRET_API_KEY });
        expect(response.status).toBe(401);
    });
});
`;
}

function main() {
    const args = process.argv.slice(2);
    const entityName = args.find(arg => !arg.startsWith('--'));
    if (!entityName) {
        console.error("Write the entity name: npm run autotest <EntityName> [--module=ROLE_MODULE]");
        process.exit(1);
    }
    const entityPath = path.join(__dirname, '../src', 'entity', `${entityName}.ts`);
    const fields = extractTestFields(entityPath, entityName);

    const testFilePath = path.join(__dirname, '../test', 'e2e', `${entityName}.e2e.test.ts`);
    if (!fs.existsSync(testFilePath)) {
        fs.writeFileSync(testFilePath, generateE2eTestContent(entityName, fields));
        console.log(`Test file created in ${testFilePath} (npm run test:e2e runs it)`);
    } else {
        console.log(`The test file already exists at ${testFilePath}, we do not overwrite.`);
    }
}

if (require.main === module) {
    main();
}
