import { CsvColumn, importerText } from "tenshi/imports/CsvImporters";

/*
    What is wrong with a row, for the person who made the file: in its language, with the name of the column it reads on
    the screen, and never the message of the database.
*/

type RowText = "required" | "invalid" | "repeated" | "notSaved" | "line" | "problem";

const TEXTS: Record<string, Record<RowText, string>> = {
    en: { required: "{column} is required", invalid: "is not valid", repeated: "could not be saved: there is already one like it", notSaved: "could not be saved", line: "Line", problem: "Problem" },
    es: { required: "Falta {column}", invalid: "no es válido", repeated: "no se pudo guardar: ya existe uno igual", notSaved: "no se pudo guardar", line: "Fila", problem: "Problema" },
    "pt-BR": { required: "Falta {column}", invalid: "não é válido", repeated: "não foi possível salvar: já existe um igual", notSaved: "não foi possível salvar", line: "Linha", problem: "Problema" },
    ja: { required: "{column}は必須です", invalid: "正しくありません", repeated: "保存できませんでした。同じものがすでにあります", notSaved: "保存できませんでした", line: "行", problem: "問題" },
    "zh-CN": { required: "缺少{column}", invalid: "无效", repeated: "无法保存：已存在相同的记录", notSaved: "无法保存", line: "行", problem: "问题" },
};

function textOf(language: string, key: RowText): string {
    const own = TEXTS[language] ?? TEXTS[Object.keys(TEXTS).find(code => code.split("-")[0] === language.split("-")[0]) ?? "en"];
    return own[key];
}

/** The two headers the file of the rows with errors adds. */
export const errorHeaders = (language: string): { line: string; problem: string } => ({ line: textOf(language, "line"), problem: textOf(language, "problem") });

/** The name of [column] as the person reads it on the screen. */
const nameOf = (column: CsvColumn, language: string): string => importerText(column.label, language, column.header);

export function requiredText(column: CsvColumn, language: string): string {
    return textOf(language, "required").replace("{column}", () => nameOf(column, language));
}

/** What the `parse` of the column said ("is not a whole number"), after the name of the column. */
export function invalidText(column: CsvColumn, said: unknown, language: string): string {
    const why = typeof said === "string" && said.trim() !== "" ? said.slice(0, 150) : textOf(language, "invalid");
    return `${nameOf(column, language)}: ${why}`;
}

/** A row the database refused: a repeated one says so, anything else only that it was not saved. */
export function notSavedText(error: unknown, language: string): string {
    const code = (error as { code?: unknown; driverError?: { code?: unknown } } | null)?.code
        ?? (error as { driverError?: { code?: unknown } } | null)?.driverError?.code;
    return textOf(language, code === "ER_DUP_ENTRY" ? "repeated" : "notSaved");
}
