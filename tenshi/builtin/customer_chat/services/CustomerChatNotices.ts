import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { Language } from "@TenshiJS/i18n/Languages";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { declareSystemNotice } from "@TenshiJS/builtin/notification/utils/NoticeTexts";
import { SystemNotice, inEveryLanguage, noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";
import { companyPage } from "@TenshiJS/services/EmailServices/EmailLinks";
import { organizationOfSpace } from "@TenshiJS/builtin/customer_chat/services/CustomerChatStore";
import { CUSTOMER_CHAT_MANAGE_PERMISSION } from "@TenshiJS/builtin/customer_chat/utils/CustomerChatPermissions";

/*
    Spec 130 (5.10): a visitor asked something the chat could not answer and left an email. The company is told in the app and by
    email, with the button to the conversation. Never the email of the visitor nor what it wrote: a notice travels outside, and the
    page checks who opens it.
*/

export const CUSTOMER_CHAT_NOTICES = Object.freeze({ MESSAGE_LEFT: "CUSTOMER_CHAT_MESSAGE_LEFT" });

/** The page of the company where its conversations are; without companies, the page of the account. */
export const CUSTOMER_CHAT_PAGE = "/org/customer-chat";
export const CUSTOMER_CHAT_OWN_PAGE = "/customer-chat";

/** The texts of the notice, in the 5 languages of Tenshi (the owner of the SaaS may rewrite them in the editor of the notices). */
const TEXTS: Readonly<Record<Language, { subject: string; message: string; short: string; open: string }>> = {
    "en": {
        subject: "A visitor left an email in your chat",
        message: "A visitor of your website asked something the chat could not answer and left an email so your team writes to them. Open the conversation to read it.",
        short: "A visitor left an email in the chat for your customers",
        open: "Open the conversation",
    },
    "es": {
        subject: "Un visitante dejó su correo en tu chat",
        message: "Un visitante de tu sitio preguntó algo que el chat no pudo responder y dejó su correo para que tu equipo le escriba. Abre la conversación para leerla.",
        short: "Un visitante dejó su correo en el chat para tus clientes",
        open: "Abrir la conversación",
    },
    "pt-BR": {
        subject: "Um visitante deixou o e-mail no seu chat",
        message: "Um visitante do seu site perguntou algo que o chat não soube responder e deixou o e-mail para a sua equipe escrever para ele. Abra a conversa para ler.",
        short: "Um visitante deixou o e-mail no chat para os seus clientes",
        open: "Abrir a conversa",
    },
    "zh-CN": {
        subject: "有访客在你的聊天中留下了邮箱",
        message: "你网站的一位访客提出了聊天无法回答的问题，并留下了邮箱，希望你的团队回复。打开对话即可查看。",
        short: "有访客在客户聊天中留下了邮箱",
        open: "打开对话",
    },
    "ja": {
        subject: "訪問者がチャットにメールアドレスを残しました",
        message: "ウェブサイトの訪問者が、チャットで答えられなかった質問をし、チームから連絡をもらうためにメールアドレスを残しました。会話を開いて確認してください。",
        short: "訪問者がお客様向けチャットにメールアドレスを残しました",
        open: "会話を開く",
    },
};

function notice(organizationId: string | null): SystemNotice {
    return {
        code: CUSTOMER_CHAT_NOTICES.MESSAGE_LEFT, type: "GENERAL",
        texts: inEveryLanguage(language => ({ subject: TEXTS[language].subject, message: TEXTS[language].message, short: TEXTS[language].short })),
        button: { label: inEveryLanguage(language => TEXTS[language].open), url: companyPage(organizationId === null ? CUSTOMER_CHAT_OWN_PAGE : CUSTOMER_CHAT_PAGE, organizationId) },
    };
}

/** Who is told about the chat of [space]: the account in single mode; the members whose role has ai.customer_chat in a company. */
export async function peopleOfChat(space: string): Promise<string[]> {
    const organizationId = organizationOfSpace(space);
    if (organizationId === null) return [space];
    const rows: Array<{ user_id: string; role_code: string }> = await (await Database.getInstance()).query(
        "SELECT user_id, role_code FROM organization_members WHERE organization_id = ? AND status = 'active' AND is_deleted = 0", [organizationId]);
    const people: string[] = [];
    for (const row of rows) {
        if ((await getPermissionService().check(row.role_code, CUSTOMER_CHAT_MANAGE_PERMISSION, organizationId)).allowed) people.push(String(row.user_id));
    }
    return people;
}

/** A visitor of the chat of [space] left an email (the bell and the email of each one). */
export async function tellMessageLeft(space: string): Promise<void> {
    await noticeUsers(await peopleOfChat(space), notice(organizationOfSpace(space)));
}

/** The owner of the SaaS can write this text their way (the editor of the notices). */
export function declareCustomerChatNotices(): void {
    declareSystemNotice(CUSTOMER_CHAT_NOTICES.MESSAGE_LEFT, () => notice(null));
}
