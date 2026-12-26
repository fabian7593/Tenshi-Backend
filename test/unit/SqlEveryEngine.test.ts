import fs from 'fs';
import path from 'path';
import ts from 'typescript';
import { translateSql } from '@TenshiJS/persistance/Dialect/EngineConnection';

/*
    Every statement written in the code of Tenshi and of the application (src/) has a translation for PostgreSQL and SQL Server. A
    statement nobody can translate fails here, not in the installation of a customer. A statement with a piece that is only known when
    it runs (a `${...}`) is not read here: the integration tests run it.
*/

const ROOT = path.resolve(__dirname, '../..');
/** What only MariaDB and MySQL have, and the code that runs it asks for the engine first. */
const ONLY_MYSQL = /^(CREATE|DROP) PROCEDURE\b|\bVEC_|\bvector\(|FULLTEXT|MATCH \(/i;
/** The connection runs these itself, with the lock of each engine. */
const LOCKS = /\b(GET|RELEASE)_LOCK\(/;
/** SQL written for one engine, in the files that know which one it is. */
const PER_ENGINE = ['tenshi/persistance/Dialect/', 'tenshi/persistance/EngineCheck.ts', 'tenshi/persistance/Setup.ts', 'tenshi/persistance/Vector/', 'tenshi/persistance/Adapters/'];

function filesOf(folder: string): string[] {
    return fs.readdirSync(path.join(ROOT, folder), { withFileTypes: true }).flatMap((entry) => {
        const file = `${folder}/${entry.name}`;
        return entry.isDirectory() ? filesOf(file) : file.endsWith('.ts') ? [file] : [];
    });
}

/** The text of a literal, or of several joined with +; null when a part is only known when it runs. */
function textOf(node: ts.Node): string | null {
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isParenthesizedExpression(node)) return textOf(node.expression);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        const [left, right] = [textOf(node.left), textOf(node.right)];
        return left === null || right === null ? null : left + right;
    }
    return null;
}

function statementsOf(file: string): Array<{ at: string; sql: string }> {
    const source = ts.createSourceFile(file, fs.readFileSync(path.join(ROOT, file), 'utf8'), ts.ScriptTarget.Latest, true);
    const found: Array<{ at: string; sql: string }> = [];
    const visit = (node: ts.Node): void => {
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken && textOf(node) === null) return;
        const sql = textOf(node)?.trim();
        if (sql === undefined) return ts.forEachChild(node, visit);
        if (/^(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|RENAME|WITH)\s+\S+\s+\S+\s+\S/.test(sql)) {
            found.push({ at: `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`, sql });
        }
    };
    visit(source);
    return found;
}

describe('every statement has a translation', () => {
    const statements = ['tenshi', 'src'].filter(folder => fs.existsSync(path.join(ROOT, folder))).flatMap(filesOf)
        .filter(file => !PER_ENGINE.some(own => file.startsWith(own))).flatMap(statementsOf).filter(({ sql }) => !ONLY_MYSQL.test(sql) && !LOCKS.test(sql));

    it.each(['postgres', 'mssql'] as const)('for %s', (engine) => {
        const refused = statements.flatMap(({ at, sql }) => {
            // The columns and the unique indexes of a table are in the server: here, the ones the INSERT names
            const columns = (/^INSERT\s+(?:IGNORE\s+)?INTO\s+\S+\s*\(([^)]*)\)/i.exec(sql)?.[1] ?? 'id').split(',').map(name => name.replace(/[`\s]/g, ''));
            const facts = { columns, identity: 'id', touched: [], uniques: columns.map(column => [column]) };
            try {
                translateSql(engine, sql, Array((sql.match(/\?/g) ?? []).length).fill(1), facts);
                return [];
            } catch (error: any) {
                return [`${at}  ${error.message}`];
            }
        });
        expect(refused).toEqual([]);
        // It read them: hundreds of migrations and queries
        expect(statements.length).toBeGreaterThan(300);
    });
});
