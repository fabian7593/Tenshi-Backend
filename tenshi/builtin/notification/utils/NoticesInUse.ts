import { config } from "@TenshiJS/index";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { NoticeTopic, topicOf } from "@TenshiJS/preferences/NoticeTopics";

/*
    Which notices of the system this SaaS can send with the configuration it has. All of them have their texts in the table, so turning
    something on later needs nothing else; the screen of the owner shows only these, and nobody wonders why there is a notice about a
    domain where no company can have one.
*/

/** Whether the notices of [topic] exist here: its module is on, and there are companies when it talks about them. */
export function topicInUse(topic: Pick<NoticeTopic, "module" | "companies">): boolean {
    return (topic.module === undefined || moduleRegistry.isActive(topic.module)) && (topic.companies !== true || isMultiTenant());
}

/** The ones that depend on something else than the module of their topic. */
const NEEDS: ReadonlyArray<readonly [RegExp, () => boolean]> = [
    [/^WELCOME$/, () => config.NOTIFICATIONS.WELCOME_ENABLED],
    [/^CUSTOM_DOMAIN_/, () => isMultiTenant() && config.TENANCY.CUSTOM_DOMAINS],
    // What does not fit in a plan are the people and the client spaces of a company
    [/^PLAN_FIT_/, () => isMultiTenant() && moduleRegistry.isActive("billing")],
    [/^TRANSFER_/, () => moduleRegistry.isActive("payments") && config.PAYMENTS.PROVIDERS.MANUAL?.ENABLED === true],
    [/^CREDITS_AUTO_PAY_FAILED$/, () => moduleRegistry.isActive("credits") && moduleRegistry.isActive("payments")],
    // The provider of AI answers to the whole application, with the module of the chat or without it
    [/^AI_PROVIDER_REFUSED$/, () => true],
    [/^AI_MODEL_BLOCKED$/, () => moduleRegistry.isActive("credits")],
];

/** Whether this SaaS can send the notice [code]. A code of the project, or one nobody knows, is in use. */
export function noticeInUse(code: string): boolean {
    const need = NEEDS.find(([codes]) => codes.test(code));
    return need !== undefined ? need[1]() : topicInUse(topicOf(code));
}
