import type { Language } from "@TenshiJS/i18n/Languages";
import type { Lead } from "@TenshiJS/entity/Lead";
import { declareNoticeTopic } from "@TenshiJS/preferences/NoticeTopics";
import { frontPage } from "@TenshiJS/services/EmailServices/EmailLinks";
import { platformPeopleWith } from "@TenshiJS/builtin/notification/utils/PlatformPeople";
import { declareSystemNotice } from "@TenshiJS/builtin/notification/utils/NoticeTexts";
import { SystemNotice, inEveryLanguage, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";

/*
    Somebody left their email on the landing page: the people of the platform who read the contacts are told, in the app and by email, with
    the button to the list. Never the email nor what the person wrote: a notice travels outside, and the page checks who opens it.
*/

export const LEAD_NOTICES = Object.freeze({ demo: "LEAD_DEMO", waitlist: "LEAD_WAITLIST" });

/** The page of the front end with the contacts. */
export const LEADS_PAGE = "/platform/leads";

interface LeadTexts { subject: string; message: string; short: string }

const TEXTS: Readonly<Record<Language, { demo: LeadTexts; waitlist: LeadTexts; open: string; topic: { name: string; description: string } }>> = {
    "en": {
        demo: {
            subject: "Somebody asked for a demo",
            message: "Somebody asked for a demo on your landing page. Open the contacts to read what they wrote and answer them.",
            short: "Somebody asked for a demo",
        },
        waitlist: {
            subject: "New people on your waiting list",
            message: "Your waiting list has new people. This notice arrives once a day at most; open the contacts to see all of them.",
            short: "New people on your waiting list",
        },
        open: "Open the contacts",
        topic: { name: "Contacts of the landing page", description: "When somebody asks for a demo or joins the waiting list." },
    },
    "es": {
        demo: {
            subject: "Alguien pidió una demostración",
            message: "Alguien pidió una demostración en tu página de inicio. Abre los contactos para leer lo que escribió y responderle.",
            short: "Alguien pidió una demostración",
        },
        waitlist: {
            subject: "Hay gente nueva en tu lista de espera",
            message: "Tu lista de espera tiene gente nueva. Este aviso llega como máximo una vez al día; abre los contactos para verlos todos.",
            short: "Hay gente nueva en tu lista de espera",
        },
        open: "Abrir los contactos",
        topic: { name: "Contactos de la página de inicio", description: "Cuando alguien pide una demostración o se une a la lista de espera." },
    },
    "pt-BR": {
        demo: {
            subject: "Alguém pediu uma demonstração",
            message: "Alguém pediu uma demonstração na sua página inicial. Abra os contatos para ler o que a pessoa escreveu e responder.",
            short: "Alguém pediu uma demonstração",
        },
        waitlist: {
            subject: "Há gente nova na sua lista de espera",
            message: "Sua lista de espera tem gente nova. Este aviso chega no máximo uma vez por dia; abra os contatos para ver todos.",
            short: "Há gente nova na sua lista de espera",
        },
        open: "Abrir os contatos",
        topic: { name: "Contatos da página inicial", description: "Quando alguém pede uma demonstração ou entra na lista de espera." },
    },
    "zh-CN": {
        demo: {
            subject: "有人申请了演示",
            message: "有人在你的首页申请了演示。打开联系人即可查看对方写的内容并回复。",
            short: "有人申请了演示",
        },
        waitlist: {
            subject: "你的候补名单有新成员",
            message: "你的候补名单有新成员。此通知每天最多发送一次；打开联系人即可查看全部。",
            short: "你的候补名单有新成员",
        },
        open: "打开联系人",
        topic: { name: "首页联系人", description: "有人申请演示或加入候补名单时。" },
    },
    "ja": {
        demo: {
            subject: "デモの申し込みがありました",
            message: "ランディングページからデモの申し込みがありました。連絡先を開いて内容を確認し、返信してください。",
            short: "デモの申し込みがありました",
        },
        waitlist: {
            subject: "ウェイトリストに新しい登録があります",
            message: "ウェイトリストに新しい登録があります。このお知らせは1日1回までです。連絡先を開くと、すべて確認できます。",
            short: "ウェイトリストに新しい登録があります",
        },
        open: "連絡先を開く",
        topic: { name: "ランディングページの連絡先", description: "デモの申し込みやウェイトリストへの登録があったとき。" },
    },
};

/** The notice of a new contact of [kind]. */
export function leadNotice(kind: Lead["kind"]): SystemNotice {
    return {
        code: LEAD_NOTICES[kind], type: "GENERAL",
        texts: inEveryLanguage(language => TEXTS[language][kind]),
        button: { label: inEveryLanguage(language => TEXTS[language].open), url: frontPage(LEADS_PAGE) },
    };
}

/** Tells the people of the platform who may read the contacts. */
export async function tellNewLead(kind: Lead["kind"]): Promise<void> {
    await noticeUsers(await platformPeopleWith("lead.get_all"), leadNotice(kind));
}

/** The notices in the editor of the owner of the SaaS, and their topic in the screen where each person chooses what to receive. */
export function declareLeadNotices(): void {
    declareSystemNotice(LEAD_NOTICES.demo, () => leadNotice("demo"));
    declareSystemNotice(LEAD_NOTICES.waitlist, () => leadNotice("waitlist"));
    declareNoticeTopic({
        key: "leads", codes: Object.values(LEAD_NOTICES), channels: ["email", "in_app"], fixed: [], audience: "super_admins", module: "leads",
        texts: inEveryLanguage(language => TEXTS[language].topic),
    });
}
