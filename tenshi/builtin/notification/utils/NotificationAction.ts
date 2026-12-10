/*
    The button of a notification (action_url and action_text), as the bell of the front end gets it.

    A template an admin wrote has its own button (table notifications). The notices the framework sends have none there, because their page
    depends on the configuration and their text on the language of the person: it travels in the payload of each notification
    (SystemNotice.ts). The template wins. From the payload only a path of the front end or an http(s) address is accepted, never another
    scheme, because POST /usernotification/add stores any JSON in it.
*/

export interface NotificationAction {
    action_url: string | null;
    action_text: string | null;
}

const PATH = /^\/(?![/\\])/;
const ADDRESS = /^https?:\/\//i;

/** The payload as an object (the driver answers the JSON column as text or already parsed). */
function payloadObject(payload: unknown): Record<string, unknown> {
    let value = payload;
    if (typeof value === "string") {
        try { value = JSON.parse(value); } catch { return {}; }
    }
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** The button of a notification: the one of its [template], else the one its [payload] carries. */
export function actionOf(template: { action_url?: string | null; action_text?: string | null } | null | undefined, payload: unknown): NotificationAction {
    if (template?.action_url) return { action_url: template.action_url, action_text: template.action_text ?? null };
    const own = payloadObject(payload);
    const url = typeof own.action_url === "string" && (PATH.test(own.action_url) || ADDRESS.test(own.action_url)) ? own.action_url : null;
    return { action_url: url, action_text: url !== null && typeof own.action_text === "string" ? own.action_text : template?.action_text ?? null };
}
