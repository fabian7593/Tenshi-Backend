/** Spec 130 (5.10): set up the chat for the customers of the company, read its conversations and delete them (multi-tenant). */
export const CUSTOMER_CHAT_MANAGE_PERMISSION = "ai.customer_chat";

/** The feature a plan lists to include the chat for the customers (with the module billing on and CUSTOMER_CHAT.BY_PLAN). */
export const CUSTOMER_CHAT_FEATURE = "customer_chat";

/** The limit of a plan: the conversations of visitors a company may have in a month (PLANS.CATALOG[].limits). */
export const CUSTOMER_CHAT_METRIC = "customer_chat_conversations_per_month";
