import fs from "fs";
import path from "path";
import { allEmailDefinitions, renderEmail } from "tenshi/services/EmailServices/EmailCatalog";
import { escapeHtml } from "tenshi/services/EmailServices/Layout/EmailLayout";
import { availableEmailLanguages } from "tenshi/utils/htmlTemplateUtils";
import { NoticePreview, noticePreviews } from "tenshi/builtin/notification/utils/NoticePreviews";

/*
    The preview of every email (npm run tenshi email preview): each email of the catalog with its sample data, in
    every language, light and dark, written as HTML files plus an index.html that lists them. It needs no
    database and no network: the owner of the brand opens index.html in a browser and approves the look.
    2.1p.2: also the billing notices (a plan active, changed, canceled, ended, a refund...): they go out in the generic
    "notificationEmail" with their own text, written in English and Spanish, so they are shown in those two languages.
*/

/** The languages the notices of the framework are written in (the rest of the people read them in English). */
const NOTICE_LANGUAGES = ["en", "es"];

export interface PreviewOptions {
    /** The folder to write (created when it does not exist; its previews are overwritten) */
    outDir: string;
    /** Languages to write; by default the ones of the emailMessages files */
    languages?: string[];
    /** The notices to show besides the catalog (default: the billing notices of the framework, see NoticePreviews.ts) */
    notices?: NoticePreview[];
}

export interface PreviewResult {
    outDir: string;
    /** The files written (relative to outDir), index.html included */
    files: string[];
    emails: number;
    /** How many notices were written (each in the languages of [languages] it is written in: en, es) */
    notices: number;
    languages: string[];
}

const SCHEMES = ["light", "dark"] as const;

/** Writes the preview and returns what it wrote. */
export function writeEmailPreview(options: PreviewOptions): PreviewResult {
    const languages = options.languages && options.languages.length > 0 ? options.languages : availableEmailLanguages();
    fs.mkdirSync(options.outDir, { recursive: true });
    const files: string[] = [];
    const rows: string[] = [];

    for (const definition of allEmailDefinitions()) {
        const cells: string[] = [];
        for (const language of languages) {
            let subject = "";
            const links: string[] = [];
            for (const scheme of SCHEMES) {
                const rendered = renderEmail(definition.id, language, definition.sample, { scheme });
                subject = rendered.subject;
                const base = `${definition.id}.${language}.${scheme}`;
                fs.writeFileSync(path.join(options.outDir, `${base}.html`), rendered.html, "utf8");
                files.push(`${base}.html`);
                links.push(`<a href="${base}.html">${scheme}</a>`);
                if (scheme === "light") {
                    fs.writeFileSync(path.join(options.outDir, `${definition.id}.${language}.txt`), rendered.text, "utf8");
                    files.push(`${definition.id}.${language}.txt`);
                    links.push(`<a href="${definition.id}.${language}.txt">text</a>`);
                }
            }
            cells.push(`<td><b>${escapeHtml(language)}</b> ${escapeHtml(subject)}<br />${links.join(" · ")}`
                + `<br /><iframe class="thumb" src="${definition.id}.${language}.light.html" title="${escapeHtml(definition.id)} ${escapeHtml(language)}" loading="lazy"></iframe></td>`);
        }
        rows.push(`<tr><th>${escapeHtml(definition.id)}<br /><small>${escapeHtml(definition.group)} · ${escapeHtml(definition.category)}</small></th>${cells.join("")}</tr>`);
    }

    // The notices: the generic email with the text of each one, in the languages it is written in
    const notices = options.notices ?? noticePreviews();
    const noticeLanguages = languages.filter(language => NOTICE_LANGUAGES.includes(language));
    if (noticeLanguages.length > 0) {
        for (const { id, notice } of notices) {
            const cells: string[] = [];
            for (const language of noticeLanguages) {
                const text = notice.texts[language as "en" | "es"];
                const variables: Record<string, string> = {
                    userName: "Alex Rivera", emailSubject: text.subject, emailContent: text.message,
                    ...(notice.button ? { buttonLabel: notice.button.label[language as "en" | "es"], buttonUrl: notice.button.url } : {}),
                };
                const links: string[] = [];
                for (const scheme of SCHEMES) {
                    const rendered = renderEmail("notificationEmail", language, variables, { scheme });
                    const base = `${id}.${language}.${scheme}`;
                    fs.writeFileSync(path.join(options.outDir, `${base}.html`), rendered.html, "utf8");
                    files.push(`${base}.html`);
                    links.push(`<a href="${base}.html">${scheme}</a>`);
                    if (scheme === "light") {
                        fs.writeFileSync(path.join(options.outDir, `${id}.${language}.txt`), rendered.text, "utf8");
                        files.push(`${id}.${language}.txt`);
                        links.push(`<a href="${id}.${language}.txt">text</a>`);
                    }
                }
                cells.push(`<td><b>${escapeHtml(language)}</b> ${escapeHtml(text.subject)}<br />${links.join(" · ")}`
                    + `<br /><iframe class="thumb" src="${id}.${language}.light.html" title="${escapeHtml(id)} ${escapeHtml(language)}" loading="lazy"></iframe></td>`);
            }
            rows.push(`<tr><th>${escapeHtml(id)}<br /><small>notice ${escapeHtml(notice.code)} · ${escapeHtml(notice.type.toLowerCase())}</small></th>${cells.join("")}</tr>`);
        }
    }

    fs.writeFileSync(path.join(options.outDir, "index.html"), indexPage(languages, rows), "utf8");
    files.push("index.html");
    return { outDir: options.outDir, files, emails: allEmailDefinitions().length, notices: noticeLanguages.length > 0 ? notices.length : 0, languages };
}

function indexPage(languages: string[], rows: string[]): string {
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Email preview</title>
<style>
body{font-family:Inter,'Segoe UI',Arial,sans-serif;background:#05070a;color:#e6edf5;margin:0;padding:24px}
h1{font-size:20px;margin:0 0 16px}
table{border-collapse:collapse;width:100%}
th,td{border:1px solid #1f2836;padding:12px;vertical-align:top;text-align:left;font-size:13px}
th{width:200px;background:#0d1117}
a{color:#38bdf8}
.thumb{width:300px;height:360px;border:1px solid #1f2836;background:#fff;margin-top:8px}
small{color:#8d9aad}
</style></head><body>
<h1>Email preview (${languages.map(escapeHtml).join(", ")}, light and dark, with sample data)</h1>
<table><tbody>${rows.join("\n")}</tbody></table>
</body></html>
`;
}
