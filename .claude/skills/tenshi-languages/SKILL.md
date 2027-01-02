---
name: tenshi-languages
description: Set the languages of a Tenshi project, which ones are active, the default one, how to add a new one, and the fonts of the receipts in Chinese and Japanese. Use when the user wants to launch in another language, turn one off, change the default language, or sees a receipt that does not come in the language of the customer. Writes with `npm run tenshi config set`.
---

# Set the languages

Follow the conventions of Tenshi (docs/en/CONVENTIONS.md). Emails, notices, errors and receipts go in the language of each person.
Tenshi ships English (`en`), Spanish (`es`), Portuguese (`pt-BR`), Chinese (`zh-CN`) and Japanese (`ja`). The guide is
`docs/en/modules/i18n.md`.

## Rules (always)

1. **Script first, LLM second.** `npm run tenshi config set` writes the configuration: do not edit `tenshi-config*.json` by hand.
2. **Never a secret.** You do not need any; do not open `.env`.
3. **Never delete data.** A language that is turned off keeps its texts in the plans, the packs and the notices.
4. **One question at a time**, in the language of the user, with your recommendation and why. Skip what they already said.
5. **Use the aliases** (`@TenshiJS/*`, `@modules/*`, `@entity/*`, `@index/*`) if you write code.

## Steps

1. **See what there is:** `npm run tenshi config get -- PREFERENCES.LANGUAGES SERVER.DEFAULT_LANGUAGE PAYMENTS.RECEIPTS.FONTS`.
2. **Ask where the first customers are.**
   - *Which ones do I turn on?* Only the ones you can answer in: a customer who reads the product in Japanese writes to you in
     Japanese. One or two to start; the others later, turning one on is one line.
   - *Which one is the default?* The one of most customers: it is used when a person has not chosen and the browser asks for one
     that is off. It must be one of the active ones.
3. **Chinese or Japanese?** The PDF of the receipt needs a font file. Without it nothing breaks: the PDF comes in the default
   language. The **user** downloads Noto Sans SC or Noto Sans JP (free, Google Fonts) and puts the `.ttf` in a folder of the project, for
   example `fonts/`. Write its path only when the file is there: the script refuses one that does not exist.
4. **Write it:** show the dry run, ask for a yes, and run it without `--dry-run` (`--env=<name>` for another environment):

   ```bash
   npm run tenshi config set -- PREFERENCES.LANGUAGES=en,es SERVER.DEFAULT_LANGUAGE=es --dry-run
   npm run tenshi config set -- PAYMENTS.RECEIPTS.FONTS.ja=fonts/NotoSansJP-Regular.ttf --dry-run
   ```
5. **A language Tenshi does not have** (French, German): the five steps of "Add a language" in `docs/en/modules/i18n.md`. Translate the
   `*.en.json` files with the words of `docs/en/i18n-glossary.md`, keep the variables (`{date}`) as they are, and run
   `npx jest test/unit/I18nTexts.test.ts`, which names what is missing. Arabic and Hebrew are not ready (they are written from right to left).
6. **Finish** with the skill `tenshi-verify`. Say what is left:
   - a new language needs the names of the plans, packs and actions in it: skill `tenshi-billing-setup`;
   - have a native speaker read the emails before launching: `npm run tenshi email preview` writes them all in one folder;
   - the web has its own texts and its own list of languages: the skills of the web project.
   - with the newsletter on, the sentence of its box is a text of the web: who changes it also changes `EMAIL.NEWSLETTER.CONSENT_VERSION`
     with `npm run tenshi config set`, because the proof of each yes keeps the version of the sentence;
   - To change a word ("Clients" to "Brands"): the emails and notices from the platform screen of notifications; the buttons and menus
     are texts of the web.
