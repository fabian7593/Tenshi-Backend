import fs from 'fs';
import path from 'path';
import ts from 'typescript';

/*
    Code generator: npm run automation <EntityName> [--module=ROLE_MODULE] [--folder=module_folder]
    Creates src/modules/<entity>/dtos/<Entity>DTO.ts and src/modules/<entity>/routers/<Entity>Routes.ts
    from src/entity/<Entity>.ts (--folder puts several entities of one module in src/modules/<folder>). The generators are exported so they can be tested (see
    test/e2e/AutomationGenerators.e2e.test.ts: the generated code compiles and its tests pass).

    A new module is made by npm run tenshi generate module <Name> (automation/ModuleGenerator.ts): entity,
    migration, DTO, validations, repository, service, controller, routes, defineModule and tests. This one
    only writes the DTO and the routes of an entity that already exists (the module generator builds on it).
*/

/** "UnitDynamicCentral" -> "UNIT_DYNAMIC_CENTRAL" (the module name of its permissions) */
export function toModuleName(entityName: string): string {
    return entityName.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
}

/** One property of the entity class. */
export interface EntityField {
    name: string;
    type: string;
}

// Excluded fields for automatic generation. tenant_id (multi-tenant, A2b) is written by the server,
// never taken from the body (GenericRepository fills it with the organization of the request)
const excludedFields = ["id", "created_date", "updated_date", "is_deleted", "tenant_id"];

/** The class [entityName] of the file [entityFilePath], or null. */
function entityClass(entityFilePath: string, entityName: string): ts.ClassDeclaration | null {
    const source = fs.readFileSync(entityFilePath, 'utf-8');
    const sourceFile = ts.createSourceFile(entityFilePath, source, ts.ScriptTarget.ES2015, true);
    let found: ts.ClassDeclaration | null = null;
    ts.forEachChild(sourceFile, (node) => {
        if (ts.isClassDeclaration(node) && node.name?.escapedText === entityName) {
            found = node;
        }
    });
    return found;
}

/** The properties of the class (name and written type), in their order. */
function properties(entityFilePath: string, entityName: string): Array<{ member: ts.PropertyDeclaration; field: EntityField }> {
    const node = entityClass(entityFilePath, entityName);
    if (node === null) {
        throw new Error(`The file ${entityFilePath} has no class ${entityName}`);
    }
    const result: Array<{ member: ts.PropertyDeclaration; field: EntityField }> = [];
    node.members.forEach(member => {
        if (ts.isPropertyDeclaration(member) && member.name && ts.isIdentifier(member.name)) {
            result.push({ member, field: { name: member.name.escapedText.toString(), type: member.type?.getText() || 'any' } });
        }
    });
    return result;
}

// Extract fields and type from entity (without id, created_date, updated_date, is_deleted)
export function extractEntityFields(entityFilePath: string, entityName: string): EntityField[] {
    return properties(entityFilePath, entityName).map(item => item.field).filter(field => !excludedFields.includes(field.name));
}

// Every field of the entity
export function extractAllFields(entityFilePath: string, entityName: string): EntityField[] {
    return properties(entityFilePath, entityName).map(item => item.field);
}

/** The text of the options object of the @Column / @PrimaryColumn decorator of [member] ("" without one). */
function columnOptions(member: ts.PropertyDeclaration): string {
    for (const decorator of ts.getDecorators(member) ?? []) {
        if (ts.isCallExpression(decorator.expression) && /Column$/.test(decorator.expression.expression.getText())) {
            return decorator.expression.arguments.map(arg => arg.getText()).join(" ");
        }
    }
    return "";
}

/**
 * The fields of the body (req.body.<field>), the relations, and the fields the POST requires: those
 * that are not nullable and have no default (a "?", "| null", nullable: true or default: makes a
 * field optional).
 */
export function extractEntityFieldsAndRelations(entityFilePath: string, entityName: string): {
    fields: string[];
    relations: string[];
    requiredFields: string[];
} {
    const fields: string[] = [];
    const relations: string[] = [];
    const requiredFields: string[] = [];

    for (const { member, field } of properties(entityFilePath, entityName)) {
        const isRelation = ts.getDecorators(member)?.some((decorator: any) =>
            ts.isCallExpression(decorator.expression) &&
            ['OneToOne', 'OneToMany', 'ManyToOne', 'ManyToMany'].includes(decorator.expression.expression.getText())
        );
        if (isRelation) {
            relations.push(field.name);
        }
        if (excludedFields.includes(field.name)) {
            continue;
        }
        fields.push(`req.body.${field.name}`);

        const options = columnOptions(member);
        const optional = member.questionToken !== undefined || /\bnull\b/.test(field.type) ||
                         /nullable:\s*true/.test(options) || /default:/.test(options) || isRelation === true;
        if (!optional) {
            requiredFields.push(`req.body.${field.name}`);
        }
    }
    return { fields, relations, requiredFields };
}

/** Where the generated files import from (the defaults are the aliases of a module of src/). */
export interface GeneratorImports {
    /** The entity, default "@entity/<Entity>" */
    entityImport?: string;
    /** The DTO from the routes, default "@modules/<entity>/dtos/<Entity>DTO" */
    dtoImport?: string;
    /** The permission module the routes validate (isValidateRole), default the UPPER_SNAKE_CASE name of the entity */
    roleModule?: string;
    /** The controller of the entity (default: a GenericController of the entity); the module generator writes its own */
    controllerImport?: string;
    /** The file with requiredBodyList(req), the fields the POST needs (default: the list written in the routes) */
    validationsImport?: string;
    /**
     * What the list answers (?sort=&order=&q= and the filters, see ListQuery): the columns it sorts by, the ones q searches
     * and its simple filters. Default: sort by id, the required fields and created_date.
     */
    list?: { sort: string[]; search: string[]; filters: Record<string, "eq" | "number" | "bool" | "date" | "day"> };
}

/**
 * The DTO of an entity. A5: the fields are read from `source` (the body, or one item of a bulk
 * request), not always from this.req.body.
 */
export function generateDtoContent(entityName: string, fields: EntityField[], getfields: EntityField[],
                                   imports: GeneratorImports = {}): string {
    const has = (name: string) => getfields.some(field => field.name === name);
    const dates = [
        has('created_date') ? '        if (isCreating) {\n            entity.created_date = new Date();\n        }' : '',
        has('updated_date') ? '        if (!isCreating) {\n            entity.updated_date = new Date();\n        }' : '',
    ].filter(Boolean).join('\n');
return `import { ${entityName} } from "${imports.entityImport ?? `@entity/${entityName}`}";
import { Request, IAdapterFromBody } from "@TenshiJS/modules/index";

/** The body of the routes of ${entityName} as an entity, and the entity as the answer. */
export default class ${entityName}DTO implements IAdapterFromBody {
    req: Request;

    constructor(req: Request) {
        this.req = req;
    }

    private buildEntity(source: any, isCreating: boolean): ${entityName} {
        const entity = new ${entityName}();
        source = source ?? {};
${fields.map(field => `        entity.${field.name} = source.${field.name};`).join('\n')}
${dates}

        return entity;
    }

    // POST
    entityFromPostBody(): ${entityName} {
        return this.buildEntity(this.req.body, true);
    }

    // PUT
    entityFromPutBody(): ${entityName} {
        return this.buildEntity(this.req.body, false);
    }

    // One item of a bulk request (POST / PATCH with a list)
    entityFromObject(obj: any, isCreating: boolean = true): ${entityName} {
        return this.buildEntity(obj, isCreating);
    }

    // GET
    entityToResponse(entity: ${entityName}): any {
        return {
${getfields.map(field => `            ${field.name}: entity.${field.name},`).join('\n')}
        };
    }

    entitiesToResponse(entities: ${entityName}[] | null): any[] {
        if (!entities) return [];
        return entities.map(entity => this.entityToResponse(entity));
    }
}
`;
}


/**
 * The router of an entity. A5: it exports the class (index.ts does `new XRoutes().getRouter()`),
 * and the role module is the UPPER_SNAKE_CASE name of its permissions.
 */
export function generateRoutesContent(entityName: string, relations: string[], routeFields: string[],
                                      imports: GeneratorImports = {}): string {
const moduleName = imports.roleModule ?? toModuleName(entityName);
const dtoImport = imports.dtoImport ?? `@modules/${entityName.toLowerCase()}/dtos/${entityName}DTO`;
const ownController = imports.controllerImport !== undefined;
// The convention of the lists: every generated list brings its sort, search and filters (the user edits them)
const list = imports.list ?? {
    sort: [...new Set(['id', ...routeFields.map(field => field.replace(/^req\.body\./, '')), 'created_date'])], search: [], filters: {},
};
const listSource = `defineListSpec({ sort: ${JSON.stringify(list.sort)}, search: ${JSON.stringify(list.search)}, filters: ${JSON.stringify(list.filters)} })`;
const controllerLine = ownController ? `import ${entityName}Controller from "${imports.controllerImport}";\n` : '';
const validationsLine = imports.validationsImport !== undefined ? `import { requiredBodyList } from "${imports.validationsImport}";\n` : '';
return `import { Request, Response,
         RequestHandler, RequestHandlerBuilder,
         ${ownController ? '' : 'GenericController, '}GenericRoutes,
         FindManyOptions } from "@TenshiJS/modules/index";
import { ${entityName} } from "${imports.entityImport ?? `@entity/${entityName}`}";
${controllerLine}${validationsLine}import ${entityName}DTO from "${dtoImport}";
import { defineListSpec } from "@TenshiJS/generics/ListQuery";

/** What the list of ${entityName} answers: ?sort=&order=&q= and its filters (a column that is not here is refused with a 400). */
const ${entityName.toUpperCase()}_LIST = ${listSource};

/**
 * The routes of ${entityName} (role module ${moduleName}): get, get_all, add, edit,
 * delete and their bulk versions.
 */
class ${entityName}Routes extends GenericRoutes {

    private buildBaseFilters(): FindManyOptions {
        return {
            ${relations.length > 0 ? `relations: ${JSON.stringify(relations)},` : ""}
            where: {}
        };
    }

    constructor() {
        super(new ${ownController ? `${entityName}Controller()` : `GenericController(${entityName})`}, "/${entityName.toLowerCase()}");
    }

    protected initializeRoutes() {
        // —————————————————————————————————————————————————————————————————————
        // SINGLE CRUD
        // —————————————————————————————————————————————————————————————————————
        this.router.get(\`\${this.getRouterName()}/get\`, async (req: Request, res: Response) => {
            const requestHandler: RequestHandler =
                new RequestHandlerBuilder(res, req)
                    .setAdapter(new ${entityName}DTO(req))
                    .setMethod("get${entityName}ById")
                    .isValidateRole("${moduleName}")
                    .isLogicalDelete()
                    .setFilters(this.buildBaseFilters())
                    .build();

            this.getController().getById(requestHandler);
        });

        this.router.get(\`\${this.getRouterName()}/get_all\`, async (req: Request, res: Response) => {
            const requestHandler: RequestHandler =
                new RequestHandlerBuilder(res, req)
                    .setAdapter(new ${entityName}DTO(req))
                    .setMethod("get${entityName}s")
                    .setListQuery(${entityName.toUpperCase()}_LIST)
                    .isValidateRole("${moduleName}")
                    .isLogicalDelete()
                    .setFilters(this.buildBaseFilters())
                    .build();

            this.getController().getAll(requestHandler);
        });

        this.router.post(\`\${this.getRouterName()}/add\`, async (req: Request, res: Response) => {
${imports.validationsImport !== undefined ? '' : `            const requiredBodyList: Array<string> = [
                ${routeFields.join(',\n                ')}
            ];

`}            const requestHandler: RequestHandler =
                new RequestHandlerBuilder(res, req)
                    .setAdapter(new ${entityName}DTO(req))
                    .setMethod("insert${entityName}")
                    .setRequiredFiles(${imports.validationsImport !== undefined ? 'requiredBodyList(req)' : 'requiredBodyList'}, ${JSON.stringify(routeFields.map(field => field.replace(/^req\.body\./, '')))})
                    .isValidateRole("${moduleName}")
                    .build();

            this.getController().insert(requestHandler);
        });

        this.router.put(\`\${this.getRouterName()}/edit\`, async (req: Request, res: Response) => {
            const requestHandler: RequestHandler =
                new RequestHandlerBuilder(res, req)
                    .setAdapter(new ${entityName}DTO(req))
                    .setMethod("update${entityName}")
                    .isValidateRole("${moduleName}")
                    .isLogicalDelete()
                    .build();

            this.getController().update(requestHandler);
        });

        this.router.delete(\`\${this.getRouterName()}/delete\`, async (req: Request, res: Response) => {
            const requestHandler: RequestHandler =
                new RequestHandlerBuilder(res, req)
                    .setAdapter(new ${entityName}DTO(req))
                    .setMethod("delete${entityName}")
                    .isValidateRole("${moduleName}")
                    .isLogicalDelete()
                    .build();

            this.getController().delete(requestHandler);
        });

        // —————————————————————————————————————————————————————————————————————
        // BULK INSERT
        // —————————————————————————————————————————————————————————————————————
        this.router.post(\`\${this.getRouterName()}/add_multiple\`, async (req: Request, res: Response) => {
            const requestHandler: RequestHandler =
                new RequestHandlerBuilder(res, req)
                    .setAdapter(new ${entityName}DTO(req))
                    .setMethod("insertMultiple${entityName}")
                    .isValidateRole("${moduleName}")
                    .build();

            this.getController().insertMultiple(requestHandler);
        });

        // —————————————————————————————————————————————————————————————————————
        // BULK UPDATE (FULL OBJECTS)
        // —————————————————————————————————————————————————————————————————————
        this.router.patch(\`\${this.getRouterName()}/edit_multiple\`, async (req: Request, res: Response) => {
            const requestHandler: RequestHandler =
                new RequestHandlerBuilder(res, req)
                    .setAdapter(new ${entityName}DTO(req))
                    .setMethod("updateMultiple${entityName}")
                    .isValidateRole("${moduleName}")
                    .isLogicalDelete()
                    .build();

            this.getController().updateMultiple(requestHandler);
        });

        // —————————————————————————————————————————————————————————————————————
        // BULK PARTIAL UPDATE BY IDS
        // —————————————————————————————————————————————————————————————————————
        this.router.patch(\`\${this.getRouterName()}/edit_multiple_by_ids\`, async (req: Request, res: Response) => {
            const requestHandler: RequestHandler =
                new RequestHandlerBuilder(res, req)
                    .setAdapter(new ${entityName}DTO(req))
                    .setMethod("updateMultiple${entityName}ByIds")
                    .setRequiredFiles([req.body.ids], ["ids"])
                    .isValidateRole("${moduleName}")
                    .isLogicalDelete()
                    .build();

            this.getController().updateMultipleByIds(requestHandler);
        });

        // —————————————————————————————————————————————————————————————————————
        // BULK DELETE
        // —————————————————————————————————————————————————————————————————————
        this.router.post(\`\${this.getRouterName()}/delete_multiple\`, async (req: Request, res: Response) => {
            const requestHandler: RequestHandler =
                new RequestHandlerBuilder(res, req)
                    .setAdapter(new ${entityName}DTO(req))
                    .setMethod("deleteMultiple${entityName}")
                    .isValidateRole("${moduleName}")
                    .isLogicalDelete()
                    .build();

            this.getController().deleteMultiple(requestHandler);
        });
    }
}

export default ${entityName}Routes;
`;
}

/** What generateModuleFiles writes. */
export interface GeneratedFiles {
    dtoFile: string;
    routesFile: string;
    /** false = the file existed and was kept */
    dtoCreated: boolean;
    routesCreated: boolean;
}

/**
 * Writes the DTO and the routes of [entityName] (read from [entityFile]) under [moduleDir]
 * (dtos/ and routers/). An existing file is never overwritten.
 */
export function generateModuleFiles(entityName: string, entityFile: string, moduleDir: string,
                                    imports: GeneratorImports = {}): GeneratedFiles {
    const dtoDir = path.join(moduleDir, 'dtos');
    const routerDir = path.join(moduleDir, 'routers');
    fs.mkdirSync(dtoDir, { recursive: true });
    fs.mkdirSync(routerDir, { recursive: true });

    const fields = extractEntityFields(entityFile, entityName);
    const getfields = extractAllFields(entityFile, entityName);
    const { requiredFields, relations } = extractEntityFieldsAndRelations(entityFile, entityName);

    const dtoFile = path.join(dtoDir, `${entityName}DTO.ts`);
    const routesFile = path.join(routerDir, `${entityName}Routes.ts`);
    const dtoCreated = !fs.existsSync(dtoFile);
    const routesCreated = !fs.existsSync(routesFile);
    if (dtoCreated) {
        fs.writeFileSync(dtoFile, generateDtoContent(entityName, fields, getfields, imports));
    }
    if (routesCreated) {
        fs.writeFileSync(routesFile, generateRoutesContent(entityName, relations, requiredFields, imports));
    }
    return { dtoFile, routesFile, dtoCreated, routesCreated };
}

/** The value of --name=value in the arguments, or null. */
export function cliOption(args: string[], name: string): string | null {
    const prefix = `--${name}=`;
    const found = args.find(arg => arg.startsWith(prefix));
    return found ? found.slice(prefix.length) : null;
}

function main() {
    const args = process.argv.slice(2);
    const entityName = args.find(arg => !arg.startsWith('--'));
    if (!entityName) {
        console.error("Write the entity name: npm run automation <EntityName> [--module=ROLE_MODULE] [--folder=module_folder]");
        process.exit(1);
    }

    const entityFile = path.join(__dirname, '../src', 'entity', `${entityName}.ts`);
    // --folder=<name>: several entities of one module in the same folder (src/modules/<name>)
    const folder = cliOption(args, 'folder') ?? entityName.toLowerCase();
    if (!/^[a-z][a-z0-9_-]*$/.test(folder)) {
        console.error("--folder must be lowercase letters, digits, _ or - (e.g. --folder=organization)");
        process.exit(1);
    }
    const moduleDir = path.join(__dirname, '../src', 'modules', folder);
    const roleModule = cliOption(args, 'module') ?? undefined;
    const result = generateModuleFiles(entityName, entityFile, moduleDir,
        { roleModule, dtoImport: `@modules/${folder}/dtos/${entityName}DTO` });

    console.log(result.dtoCreated ? `DTO file created in ${result.dtoFile}` : `The DTO file already exists (${result.dtoFile}): not overwritten.`);
    console.log(result.routesCreated ? `Routes file created in ${result.routesFile}` : `The routes file already exists (${result.routesFile}): not overwritten.`);

    // The schema comes from the migrations (DB.SYNCHRONIZE is false by default)
    console.log(`Next:\n` +
        `  1. declare the module: src/modules/${entityName.toLowerCase()}/${entityName}Module.ts with defineModule ` +
        `(routes: () => [new ${entityName}Routes()], entities: [${entityName}], migrations: [appModuleMigrationsDir("${entityName.toLowerCase()}")]) ` +
        `and add it to APP_MODULES in src/appModules.ts;\n` +
        `  2. give the role module ${roleModule ?? toModuleName(entityName)} its permissions in that defineModule: ` +
        `permissions: [{ module: "${roleModule ?? toModuleName(entityName)}", actions: ["CREATE", "UPDATE", "DELETE", "GET_BY_ID", "GET_ALL"] }] (the admin gets them; grantTo adds the client);\n` +
        `  3. create its table: npm run migration:generate -- Add${entityName} (move the file to src/migrations/${entityName.toLowerCase()}) ` +
        `&& npm run migration:run;\n` +
        `  4. its e2e test: npm run autotest ${entityName}`);
}

if (require.main === module) {
    main();
}
