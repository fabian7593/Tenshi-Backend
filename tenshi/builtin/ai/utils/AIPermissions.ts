/** The permission to read the AI usage of the whole active organization (GET /ai/usage/summary?scope=organization). */
export const AI_USAGE_ORGANIZATION_PERMISSION = "ai.usage_organization";

/** 3.1.17: the permission to write the instructions of the AI of the space (multi-tenant): the company, an agency or a client workspace. */
export const AI_INSTRUCTIONS_PERMISSION = "ai.instructions";

/** 3.1.19: the permission to decide what the AI may use in the space (multi-tenant): its sources, the general knowledge, the web. */
export const AI_KNOWLEDGE_PERMISSION = "ai.knowledge";

/** 3.1.21: the permission to set the rules of the AI of the space (multi-tenant) and to see the questions they stopped. */
export const AI_RULES_PERMISSION = "ai.rules";

/** 3.1.24: the permission to write the tasks of the company (multi-tenant), the ones its people use in the chat. */
export const AI_TASKS_PERMISSION = "ai.tasks";
