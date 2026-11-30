import path from 'path';
import ts from 'typescript';
import {
    extractAllFields, extractEntityFields, extractEntityFieldsAndRelations,
    generateDtoContent, generateRoutesContent, toModuleName
} from '../../automation/Automation';

const ENTITY = path.resolve(__dirname, '../../tenshi/entity/UnitDynamicCentral.ts');

/** The generated code must be valid TypeScript (syntax only). */
function syntaxErrors(code: string): string[] {
    const output = ts.transpileModule(code, { reportDiagnostics: true, compilerOptions: { experimentalDecorators: true } });
    return (output.diagnostics ?? []).map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
}

describe('code generator (npm run automation)', () => {
    const fields = extractEntityFields(ENTITY, 'UnitDynamicCentral');
    const allFields = extractAllFields(ENTITY, 'UnitDynamicCentral');
    const { fields: routeFields, relations } = extractEntityFieldsAndRelations(ENTITY, 'UnitDynamicCentral');

    it('reads the fields of the entity', () => {
        expect(fields.map(f => f.name)).toEqual(expect.arrayContaining(['code', 'name', 'value1', 'user_id']));
        expect(fields.map(f => f.name)).not.toContain('id');
        expect(allFields.map(f => f.name)).toContain('id');
        expect(routeFields).toContain('req.body.code');
        expect(relations).toEqual([]);
    });

    it('A5: the DTO builds the entity from its source (one item of a bulk request), not from req.body', () => {
        const dto = generateDtoContent('UnitDynamicCentral', fields, allFields);
        expect(dto).toContain('entity.code = source.code;');
        expect(dto).not.toContain('= this.req.body.code');
        expect(dto).toContain('entityFromObject(obj: any, isCreating: boolean = true)');
        expect(syntaxErrors(dto)).toEqual([]);
    });

    it('A5: the router exports the class (index.ts does new XRoutes().getRouter())', () => {
        const routes = generateRoutesContent('UnitDynamicCentral', relations, routeFields);
        expect(routes).toContain('export default UnitDynamicCentralRoutes;');
        expect(routes).not.toContain('export default new');
        expect(routes).toContain('.isValidateRole("UNIT_DYNAMIC_CENTRAL")');
        expect(syntaxErrors(routes)).toEqual([]);
    });

    it('uses the UPPER_SNAKE_CASE module names of the permissions', () => {
        expect(toModuleName('UnitDynamicCentral')).toBe('UNIT_DYNAMIC_CENTRAL');
        expect(toModuleName('Document')).toBe('DOCUMENT');
        expect(toModuleName('UserNotification2')).toBe('USER_NOTIFICATION2');
    });
});
