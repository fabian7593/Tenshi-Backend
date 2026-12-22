/**
 * Guard: SQL is never built by pasting values into its text. It reads the sources (src, tenshi), so
 * it also stops future code.
 *
 * Every SQL text given to .query(), Raw() or a query builder method that takes SQL (where, andWhere,
 * orderBy, select, set...) may only contain, besides string literals:
 *  - constants (UPPER_CASE names);
 *  - identifiers that went through quoteIdentifier() or the vector DDL helpers;
 *  - one of the REVIEWED expressions below, each with the reason it is code and not data.
 * A new interpolation (`${x}`) or concatenation (" ... " + x) fails here: pass the value as a
 * parameter (`?` or `:name`), or, if it really is code, review it and add it with its reason.
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '../..');

function tsFiles(dir: string): string[] {
    const files: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) files.push(...tsFiles(full));
        else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) files.push(full);
    }
    return files;
}

const SOURCES = ['src', 'tenshi'].flatMap(dir => tsFiles(path.join(ROOT, dir)))
    .map(file => ({ file: path.relative(ROOT, file).split(path.sep).join('/'), text: fs.readFileSync(file, 'utf8') }));

/** The SQL-taking calls: .query( Raw( and the query builder methods with SQL text. */
const SQL_CALL = /(?:\.query|\bRaw|\.(?:where|andWhere|orWhere|having|andHaving|orHaving|orderBy|addOrderBy|groupBy|addGroupBy|select|addSelect|leftJoin|leftJoinAndSelect|innerJoin|innerJoinAndSelect|set))\s*\(\s*(?:\w+\s*=>\s*)?/g;

/** Index just after the string or template literal that starts at [start]. */
function skipLiteral(text: string, start: number): number {
    const quote = text[start];
    for (let i = start + 1; i < text.length; i++) {
        if (text[i] === '\\') { i++; continue; }
        if (quote === '`' && text[i] === '$' && text[i + 1] === '{') { i = skipBalanced(text, i + 1) - 1; continue; }
        if (text[i] === quote) return i + 1;
    }
    return text.length;
}

/** Index just after the bracket group that starts at [start] ("(", "{" or "["). */
function skipBalanced(text: string, start: number): number {
    const closing: Record<string, string> = { '(': ')', '{': '}', '[': ']' };
    const stack: string[] = [];
    for (let i = start; i < text.length; i++) {
        const char = text[i];
        if (char === '"' || char === "'" || char === '`') { i = skipLiteral(text, i) - 1; continue; }
        if (closing[char]) stack.push(closing[char]);
        else if (char === stack[stack.length - 1]) { stack.pop(); if (stack.length === 0) return i + 1; }
    }
    return text.length;
}

/** The first argument of the call whose argument list starts at [start] (after the "("). */
function firstArgument(text: string, start: number): string {
    for (let i = start; i < text.length; i++) {
        const char = text[i];
        if (char === '"' || char === "'" || char === '`') { i = skipLiteral(text, i) - 1; continue; }
        if (char === '(' || char === '{' || char === '[') { i = skipBalanced(text, i) - 1; continue; }
        if (char === ',' || char === ')') return text.slice(start, i);
    }
    return text.slice(start);
}

/** The ${...} expressions of the template literals of [argument]. */
function interpolations(argument: string): string[] {
    const found: string[] = [];
    for (let i = 0; i < argument.length; i++) {
        const char = argument[i];
        if (char === '"' || char === "'") { i = skipLiteral(argument, i) - 1; continue; }
        if (char !== '`') continue;
        for (let j = i + 1; j < argument.length && argument[j] !== '`'; j++) {
            if (argument[j] === '\\') { j++; continue; }
            if (argument[j] === '$' && argument[j + 1] === '{') {
                const end = skipBalanced(argument, j + 1);
                found.push(argument.slice(j + 2, end - 1).trim());
                j = end - 1;
            }
        }
        i = skipLiteral(argument, i) - 1;
    }
    return found;
}

/** The operands of a top-level "+" concatenation that are not string literals. */
function concatenatedValues(argument: string): string[] {
    const operands: string[] = [];
    let current = '';
    for (let i = 0; i < argument.length; i++) {
        const char = argument[i];
        if (char === '"' || char === "'" || char === '`') { const end = skipLiteral(argument, i); current += argument.slice(i, end); i = end - 1; continue; }
        if (char === '(' || char === '{' || char === '[') { const end = skipBalanced(argument, i); current += argument.slice(i, end); i = end - 1; continue; }
        if (char === '+') { operands.push(current.trim()); current = ''; continue; }
        current += char;
    }
    operands.push(current.trim());
    if (operands.length < 2) return [];
    return operands.filter(operand => operand !== '' && !/^(["'])(?:\\.|(?!\1).)*\1$/s.test(operand) && !/^`[^`$]*`$/.test(operand));
}

/** Always safe: constants, identifiers checked by quoteIdentifier, the DDL helpers of MigrationHelpers. */
const SAFE = /^(?:[A-Z][A-Z0-9_]*|quoteIdentifier\([^)]*\)|vectorColumnDefinition\([\s\S]*\)|vectorIndexDefinition\([\s\S]*\))$/;

/** Reviewed: code, never data from a request or the database. */
const REVIEWED: Record<string, Record<string, string>> = {
    'tenshi/builtin/organization/services/AgencyService.ts': {
        'from': 'the people of a client who may become its owner: fixed text of the method (tables, joins, fixed statuses); the client, the agency, the page and its size go as parameters',
    },
    'tenshi/credits/FreePlanCredits.ts': {
        'from': 'the free credits of the month: one of two fixed texts of the method (companies or people, by the tenancy mode of the configuration); the date and the owner go as parameters',
        'covered': 'the free credits of the month: a fixed text of the method that leaves out the clients an agency pays for (on only when agencies are on); nothing of a request',
        'ownerId === null ? "" : "AND o.id = ? "': 'the free credits of the month: a fixed condition with a placeholder; the owner goes as a parameter',
        '`SELECT o.id, o.created_date FROM ${from}AND (w.free_until IS NULL OR w.free_until <= ?) `': 'the free credits of the month: the first line of the statement with the fixed FROM above',
        '`AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.current_owner = o.id) ${covered}${ownerId === null ? "" : "AND o.id = ? "}ORDER BY o.id LIMIT ?`': 'the free credits of the month: the second line, with the fixed fragments above; the owner and the size of the batch go as parameters',
    },
    'tenshi/builtin/organization/utils/CompanyItems.ts': {
        'columns': '3.1.24: the fixed list of columns of the service that asks (a constant of its file)',
        'table': '3.1.24: one of two names of the code ("ai_tasks" or "report_dashboards", by its type); the space and the person go as parameters',
        '`SELECT ${columns} FROM ${table} WHERE (space = ? AND (scope = \'space\' OR (scope = \'person\' AND user_id = ?))) `': '3.1.24: the same statement, joined to its second line of fixed text',
    },
    'tenshi/reports/files/SlidesFile.ts': {
        'index + 1': '3.1.25: not SQL: the path of a slide in the Map of files of a presentation',
        'logo.type': '3.1.25: not SQL: the path of the logo in that Map ("png" or "jpeg", by its type)',
    },
    'tenshi/reports/files/SpreadsheetFile.ts': {
        'index + 1': '3.1.25: not SQL: the path of a sheet in the Map of files of a workbook',
    },
    'tenshi/builtin/organization/repositories/OrganizationRepositories.ts': {
        "assignments": "column names from the fixed list BRANDING_COLUMNS through quoteIdentifier (never the keys of the request); the values go as parameters",
    },
    'tenshi/builtin/customer_chat/services/CustomerChatStore.ts': {
        '`SELECT ${LISTED_COLUMNS}, `': 'phase 4: the fixed columns of the conversation (the constant CONVERSATION_COLUMNS of this file) with the name of the table; the space, the page and its size go as parameters',
    },
    'tenshi/builtin/log/services/LogSearchService.ts': {
        '`l.device_information, l.data, l.user_id, u.email AS person_email, u.first_name AS person_first, u.last_name AS person_last ${LOG_FROM}${WHERE} `': 'phase 4: the second line of the statement, with the constant FROM and the WHERE of fixed text built by the method; the filters, the page and its size go as parameters',
    },
    'tenshi/ai/usage/UsageRepository.ts': {
        'GROUP_KEY_SQL[group]': '3.2.5: one of the fixed column names of the constant GROUP_KEY_SQL, by the typed group the service checked; the dates and the filters go as parameters',
    },
    'tenshi/tenancy/BillingOwnerMove.ts': {
        "t.sql": "a fragment written by this file (a join through the owner membership, fixed table names); the owners go as parameters",
        "t.target": "a fragment written by this file (a join through the owner membership, fixed table names); the owners go as parameters",
        "`SELECT DISTINCT a.current_owner AS id FROM subscriptions a${t.sql} `": "a fragment written by this file (a join through the owner membership, fixed table names); the owners go as parameters",
        "`INNER JOIN subscriptions b ON b.current_owner = ${t.target} WHERE a.current_owner IN (?)`": "a fragment written by this file (a join through the owner membership, fixed table names); the owners go as parameters",
        "`SELECT DISTINCT a.owner_id AS id FROM credit_wallets a${t.sql} `": "a fragment written by this file (a join through the owner membership, fixed table names); the owners go as parameters",
        "`INNER JOIN credit_wallets b ON b.owner_type = ? AND b.owner_id = ${t.target} WHERE a.owner_type = ? AND a.owner_id IN (?)`": "a fragment written by this file (a join through the owner membership, fixed table names); the owners go as parameters",
        "`SELECT DISTINCT a.owner_id AS id FROM billing_trials a${t.sql} `": "a fragment written by this file (a join through the owner membership, fixed table names); the owners go as parameters",
        "`INNER JOIN billing_trials b ON b.owner_id = ${t.target} WHERE a.owner_id IN (?)`": "a fragment written by this file (a join through the owner membership, fixed table names); the owners go as parameters",
        "`SELECT DISTINCT a.owner_id AS id FROM usage_counters a${t.sql} `": "a fragment written by this file (a join through the owner membership, fixed table names); the owners go as parameters",
        "`INNER JOIN usage_counters b ON b.owner_id = ${t.target} AND b.metric = a.metric AND b.period_key = a.period_key `": "a fragment written by this file (a join through the owner membership, fixed table names); the owners go as parameters",
        "tenantOf": "a fragment written by this file (a join through the owner membership, fixed table names); the owners go as parameters",
        "name": "a fragment written by this file (a join through the owner membership, fixed table names); the owners go as parameters",
        "`UPDATE ${quoteIdentifier(table)} c INNER JOIN credit_wallets w ON w.id = c.wallet_id SET c.tenant_id = w.tenant_id `": "a fragment written by this file (a join through the owner membership, fixed table names); the owners go as parameters",
    },
    'tenshi/tenancy/PerUserMove.ts': {
        "accounts.sql": "a fragment written by this file: table and column names come from the entity metadata through quoteIdentifier, the conditions are fixed text with ? and the values go as parameters",
        "quoted(info.table)": "a fragment written by this file: table and column names come from the entity metadata through quoteIdentifier, the conditions are fixed text with ? and the values go as parameters",
        "quoted(info.column)": "a fragment written by this file: table and column names come from the entity metadata through quoteIdentifier, the conditions are fixed text with ? and the values go as parameters",
        "when": "a fragment written by this file: table and column names come from the entity metadata through quoteIdentifier, the conditions are fixed text with ? and the values go as parameters",
        "path.joins": "a fragment written by this file: table and column names come from the entity metadata through quoteIdentifier, the conditions are fixed text with ? and the values go as parameters",
        "path.user": "a fragment written by this file: table and column names come from the entity metadata through quoteIdentifier, the conditions are fixed text with ? and the values go as parameters",
        "owner.sql": "a fragment written by this file: table and column names come from the entity metadata through quoteIdentifier, the conditions are fixed text with ? and the values go as parameters",
        "`SELECT COALESCE(SUM(CASE WHEN ${when} AND u.id IS NOT NULL THEN 1 ELSE 0 END), 0) AS fill FROM ${quoted(info.table)} t${path.joins} `": "a fragment written by this file: table and column names come from the entity metadata through quoteIdentifier, the conditions are fixed text with ? and the values go as parameters",
        "`LEFT JOIN users u ON u.id = ${path.user} AND ${owner.sql} WHERE t.${quoted(info.column)} IS NULL`": "a fragment written by this file: table and column names come from the entity metadata through quoteIdentifier, the conditions are fixed text with ? and the values go as parameters",
        "set.join(\", \")": "a fragment written by this file: table and column names come from the entity metadata through quoteIdentifier, the conditions are fixed text with ? and the values go as parameters",
        "where": "a fragment written by this file: table and column names come from the entity metadata through quoteIdentifier, the conditions are fixed text with ? and the values go as parameters",
        "`UPDATE ${quoted(info.table)} t${path.joins} INNER JOIN users u ON u.id = ${path.user} AND ${owner.sql} `": "a fragment written by this file: table and column names come from the entity metadata through quoteIdentifier, the conditions are fixed text with ? and the values go as parameters",
        "`SET ${set.join(\", \")} WHERE ${where}`": "a fragment written by this file: table and column names come from the entity metadata through quoteIdentifier, the conditions are fixed text with ? and the values go as parameters",
    },
    'tenshi/ai/rag/RagFulltextIndex.ts': {
        'table': 'the constant RAG_CHUNKS_TABLE of the same file (the table of the entity RagChunk), never data of a request',
    },
    'tenshi/builtin/organization/services/OrganizationRoleService.ts': {
        'rows.map(() => "(?, ?, ?)").join(", ")': 'one fixed group of placeholders per row: the values go as parameters',
        'sets.join(", ")': 'fixed fragments "name = ?", "description = ?", "level = ?" chosen by the code; the values go as parameters',
    },
    'tenshi/billing/SubscriptionRepository.ts': {
        'manager ? " FOR UPDATE" : ""': 'fixed keyword: the row is locked only inside a transaction of the caller',
    },
    'tenshi/migrations/1795478400800-PreferencesAndBilling.ts': {
        'table': 'a fixed list of table names of the same migration (down)',
    },
    'tenshi/persistance/MigrationHelpers.ts': {
        'definition': 'column type written by the migration author (code)',
        'table': 'quoteIdentifier(options.table) of the same function',
        'list': 'columns joined after quoteIdentifier()',
        'unique ? "UNIQUE " : ""': 'fixed keyword',
    },
    'tenshi/persistance/Setup.ts': {
        'config.DB.NAME': 'database name of the server configuration, checked against /^[A-Za-z0-9_$-]{1,64}$/ before',
    },
    'tenshi/seeds/DeleteDBSeed.ts': {
        'config.DB.NAME': 'database name of the server configuration, checked against /^[A-Za-z0-9_$-]{1,64}$/ before (development only)',
    },
    'tenshi/generics/Repository/GenericRepository.ts': {
        'alias': 'query builder alias given by the code',
        'this.dataSource.driver.escape(metadata.databaseName)': 'column name from the entity metadata (checked to be a vector column)',
    },
    'tenshi/migrations/notification/1795478400120-Notifications.ts': {
        'uuid': 'uuidColumnType(): "uuid" or "varchar(36)"',
    },
    'tenshi/migrations/notification/1795478404400-NotificationVersions.ts': {
        'joins': 'the JOIN lines of the procedure, one of the two fixed texts of the same migration (up and down)',
    },
    'tenshi/modules/ModuleStateRepository.ts': {
        'quoted(table)': 'table name of the entities or the definition of a module, with backticks (never from a request)',
    },
    'tenshi/modules/ModuleData.ts': {
        'quoted(table)': 'table name of the entities or the definition of a module, or of SHOW CREATE TABLE (never from a request)',
        'columns': 'column names read from the rows of that table',
        'values': 'every value through sqlLiteral() (the backup file is never sent to the database by this code)',
        'quoted(MIGRATIONS_TABLE)': 'the constant name of the migrations table',
    },
    'tenshi/migrations/1795478400000-CoreSchema.ts': {
        'uuid': 'uuidColumnType(): "uuid" or "varchar(36)"',
    },
    'tenshi/builtin/auth/repositories/UserSessionRepository.ts': {
        'filter': 'one of two fixed conditions of the code (the dates and the user id go as parameters)',
        'day': 'a fixed SQL expression of the code (DATE_FORMAT of a column)',
    },
    'tenshi/builtin/organization/services/OrganizationConsoleList.ts': {
        'where': '2.1p: fixed conditions of this file with ? (the search, the kind, the state) plus the WHERE of listSql, whose column names come from the list spec; every value goes as a parameter',
        'order': '2.1p: the ORDER BY of listSql (column names from the list spec, asc or desc) or a fixed order of this file',
    },
    'tenshi/builtin/audit/validations/AuditFilters.ts': {
        'column': 'the alias of the column that TypeORM gives to Raw (the person that was written goes as a parameter)',
    },
    'tenshi/builtin/audit/validations/AuditTopics.ts': {
        'anyStart(column)': 'the alias of the column that TypeORM gives to Raw and :topic0, :topic1... (the fixed list of the file goes as parameters)',
    },
    'tenshi/builtin/role/repositories/RoleDbRepository.ts': {
        'placeholders': 'only "(?, ?, ?)" groups, one per row (the values go as parameters)',
    },
    'tenshi/rbac/RbacSeeder.ts': {
        'placeholders': 'only "(?, ?, \'all\')" groups, one per row (the values go as parameters)',
    },
    'tenshi/ai/agents/RunRepository.ts': {
        'sets': 'F1: "`column` = ?" for each key of RunChanges written by the code, through quoteIdentifier (the values go as parameters)',
    },
};

interface Finding { file: string; line: number; expr: string }

/**
 * true for every character that is inside a comment or a string/template literal (code generated as
 * text, examples in comments): a SQL call there is not a call. Regex literals are skipped too, so a
 * quote inside one does not open a string.
 */
function nonCodeMask(text: string): boolean[] {
    const mask = new Array<boolean>(text.length).fill(false);
    const mark = (from: number, to: number) => { for (let k = from; k < to; k++) mask[k] = true; };
    let previous = '';
    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (char === '/' && text[i + 1] === '/') { const end = text.indexOf('\n', i); mark(i, end < 0 ? text.length : end); i = end < 0 ? text.length : end; continue; }
        if (char === '/' && text[i + 1] === '*') { const end = text.indexOf('*/', i + 2); mark(i, end < 0 ? text.length : end + 2); i = end < 0 ? text.length : end + 1; continue; }
        if (char === '/' && (previous === '' || '(,=:[!&|?{};'.includes(previous))) {
            let j = i + 1, inClass = false;
            for (; j < text.length && text[j] !== '\n'; j++) {
                if (text[j] === '\\') { j++; continue; }
                if (text[j] === '[') inClass = true; else if (text[j] === ']') inClass = false;
                else if (text[j] === '/' && !inClass) break;
            }
            mark(i, j + 1); i = j; previous = '/'; continue;
        }
        if (char === '"' || char === "'" || char === '`') { const end = skipLiteral(text, i); mark(i, end); i = end - 1; previous = char; continue; }
        if (!/\s/.test(char)) previous = char;
    }
    return mask;
}

function sqlValues(): Finding[] {
    const found: Finding[] = [];
    for (const { file, text } of SOURCES) {
        const mask = nonCodeMask(text);
        for (const match of text.matchAll(SQL_CALL)) {
            if (mask[match.index!]) continue;
            const start = match.index! + match[0].length;
            const argument = firstArgument(text, start);
            const line = text.slice(0, start).split('\n').length;
            for (const expr of [...interpolations(argument), ...concatenatedValues(argument)]) {
                found.push({ file, line, expr });
            }
        }
    }
    return found;
}

describe('no SQL built by pasting values', () => {
    it('sees the SQL of the code (it is not passing on an empty scan)', () => {
        const found = sqlValues().map(f => `${f.file}  ${f.expr}`);
        expect(found).toEqual(expect.arrayContaining([
            'tenshi/persistance/MigrationHelpers.ts  definition',
            'tenshi/persistance/Setup.ts  config.DB.NAME',
            'tenshi/migrations/1795478400000-CoreSchema.ts  uuid',
        ]));
        // The raw SQL of the framework is there too, with placeholders
        const revocation = SOURCES.find(s => s.file === 'tenshi/utils/nodeCacheUtils.ts')!.text;
        expect(revocation).toContain('WHERE token_hash = ? AND expires_at > ?');
    });

    it('every value goes as a parameter', () => {
        const unsafe = sqlValues()
            .filter(f => !SAFE.test(f.expr) && !REVIEWED[f.file]?.[f.expr])
            .map(f => `${f.file}:${f.line}  ${f.expr}`);
        expect(unsafe).toEqual([]);
    });

    it('catches a pasted value (self-check of the scanner)', () => {
        const sample = 'await ds.query(`SELECT * FROM users WHERE email = \'${email}\'`);\nawait ds.query("DELETE FROM t WHERE id = " + id);';
        const found: string[] = [];
        for (const match of sample.matchAll(SQL_CALL)) {
            const argument = firstArgument(sample, match.index! + match[0].length);
            found.push(...interpolations(argument), ...concatenatedValues(argument));
        }
        expect(found).toEqual(['email', 'id']);
    });
});
