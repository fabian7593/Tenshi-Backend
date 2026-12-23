/*
    Reads the HTML templates of the emails and fills their variables, in the language asked.
*/
import fs from 'fs';
import path from 'path';
import ConfigManager  from "tenshi/config/ConfigManager";
import { resolveLanguage } from "tenshi/i18n/Languages";
// The same object for the whole life of the process (a hot reload changes it in place)
const config = ConfigManager.getInstance().getConfig();

// Computed on every use: URL_FILES.TEMPLATES_PATH / EMAIL_LANGUAGES_PATH can change without a restart
const templatesDir = () => path.join(__dirname, config.URL_FILES.TEMPLATES_PATH);
const messagesMultiLanguagesDir = () => path.join(__dirname, config.URL_FILES.EMAIL_LANGUAGES_PATH);

/** The languages the emails speak: the codes of the files emailMessages.<code>.json (sorted). */
export function availableEmailLanguages(): string[] {
    try {
        return fs.readdirSync(messagesMultiLanguagesDir())
            .map(name => /^emailMessages\.([A-Za-z0-9_-]+)\.json$/.exec(name)?.[1])
            .filter((code): code is string => typeof code === "string")
            .sort();
    } catch {
        return [];
    }
}

/** The names (without ".html") of the HTML templates of the project (the folder of URL_FILES.TEMPLATES_PATH), sorted. */
export function availableHtmlTemplates(): string[] {
    try {
        return fs.readdirSync(templatesDir())
            .map(name => /^([A-Za-z0-9_-]+)\.html$/.exec(name)?.[1])
            .filter((name): name is string => typeof name === "string")
            .sort();
    } catch {
        return [];
    }
}

/** The file of messages of [language] as it was read last (read again when the file changes); null when there is none. */
const messageFiles = new Map<string, { mtime: number; messages: { [key: string]: string } }>();
function messagesOf(language: string): { [key: string]: string } | null {
    const filePath = path.join(messagesMultiLanguagesDir(), `emailMessages.${language}.json`);
    if (!fs.existsSync(filePath)) return null;
    const mtime = fs.statSync(filePath).mtimeMs;
    const cached = messageFiles.get(filePath);
    if (cached && cached.mtime === mtime) return cached.messages;
    const messages = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    messageFiles.set(filePath, { mtime, messages });
    return messages;
}

const missingMessages = new Set<string>();

/**
 * The texts of the emails in [language] (any form of a tag: "pt", "es-MX"). A text the language does not have is the one of the
 * default language and else the English one, and the log says once which are missing; a text is never empty by accident.
 */
function loadMessages(language: string): { [key: string]: string } {
    const code = resolveLanguage(language) ?? (/^[A-Za-z0-9_-]{1,20}$/.test(language) ? language : "en");
    const english = messagesOf("en") ?? {};
    const fallback = messagesOf(config.SERVER.DEFAULT_LANGUAGE) ?? {};
    const own = messagesOf(code);
    if (own === null) return { ...english, ...fallback };
    const missing = Object.keys(english).filter(key => own[key] === undefined);
    if (missing.length > 0 && !missingMessages.has(code)) {
        missingMessages.add(code);
        console.warn(`i18n: emailMessages.${code}.json has no text for ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? "..." : ""}: the default language is used`);
    }
    return { ...english, ...fallback, ...own };
}

/** All the texts of the emails in [language] (the default language, else English, for what it does not have). */
export function getEmailMessages(language: string): { [key: string]: string } {
    return loadMessages(language);
}

export function getMessageEmail(key: string, language: string, acronymous: string | null = null): string {
    const messages = loadMessages(language);
    return messages[key + (acronymous == null ? "Subject" : acronymous)];
}

/**
 * Replaces the text in the HTML template with the provided messages and variables.
 *
 * @param {string} template - The HTML template to be updated.
 * @param {Object.<string, string>} messages - The messages to replace the placeholders in the template.
 * @param {Object.<string, string>} variables - The dynamic variables to replace in the template.
 * @return {string} The updated HTML template.
 */
function replaceTemplateText(template: string, messages: { [key: string]: string }, variables: { [key: string]: string }): string {
    let updatedTemplate = template;
    
    // A company without a logo shows its name, not a broken picture
    if (!config.COMPANY.LOGO) {
        updatedTemplate = updatedTemplate.replace(/<img class="logo"[^>]*>/g, '<strong style="font-size: 22px;">{{ companyName }}</strong>');
    }

    // Replace messages placeholders
     updatedTemplate = replaceVariables(updatedTemplate, messages);

      // Replace company related placeholders
      updatedTemplate = updatedTemplate
      // Replace company domain placeholder
      .replace(/\{\{ companyDomain \}\}/g, config.COMPANY.LANDING_PAGE)
      // Replace company name placeholder
      .replace(/\{\{ companyName \}\}/g, config.COMPANY.NAME)
      // Replace company logo placeholder
      .replace(/\{\{ companyLogo \}\}/g, config.COMPANY.LOGO)
      // Replace main color placeholder
      .replace(/mainColor/g, config.COMPANY.MAIN_COLOR)
      // Replace background color
      .replace(/backgroundColor/g, config.COMPANY.BACKGROUND_COLOR)
      // Replace year by the current year
      .replace(/\{\{ year \}\}/g, new Date().getFullYear().toString());

    // Replace dynamic variables placeholders
     updatedTemplate = replaceVariables(updatedTemplate, variables);

    return updatedTemplate;
}


export function replaceVariables(template:string, jsonData: { [key: string]: string }): string {

    for (const [key, value] of Object.entries(jsonData)) {
        // Replace the variable placeholder in the template
        const placeholder = `{{ ${key} }}`;
        const regex = new RegExp(placeholder, 'g');
        template = template.replace(regex, value);
    }

    return template;
}
    

/**
 * Retrieves an email template for the specified language and replaces the placeholders with the provided variables.
 *
 * @param {string} templateName - The name of the email template file (without the extension).
 * @param {string} language - The language code for the desired template.
 * @param {Object.<string, string>} variables - The dynamic variables to replace in the template.
 * @return {string} The updated HTML template.
 */
// Ejemplo de uso
export function getEmailTemplate(templateName: string, language: string | null, variables: { [key: string]: string }): string {
    // Construct the path to the email template file
    const templatePath = path.join(templatesDir(), `${templateName}.html`);

    // Read the contents of the email template file
    const templateContent = fs.readFileSync(templatePath, 'utf8');

    // Load the messages for the specified language; {{ lang }} is its code (<html lang="{{ lang }}">)
    const lang = resolveLanguage(language) ?? config.SERVER.DEFAULT_LANGUAGE;
    const messages = loadMessages(lang);

    // Replace the placeholders in the template with the provided variables and messages
    return replaceTemplateText(templateContent, messages, { lang, ...variables });
}
