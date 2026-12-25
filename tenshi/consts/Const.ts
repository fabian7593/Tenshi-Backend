/*
    The constants of the framework: function names, HTTP request kinds, status and message keys, regex
    keys and enums. Messages are keys of messages.json, never texts.
*/
export class ConstFunctions {
    public static readonly CREATE: string = "CREATE";
    public static readonly UPDATE: string = "UPDATE";
    public static readonly DELETE: string = "DELETE";
    public static readonly GET_ALL: string = "GET_ALL";
    public static readonly GET_BY_ID: string = "GET_BY_ID";
    public static readonly CONTROLLER: string = "_CONTROLLER";
}

export class ConstHTTPRequest {
    public static readonly LOGIN_SUCCESS: string = "LOGIN_SUCCESS";
    public static readonly LOGOUT_SUCCESS: string = "LOGOUT_SUCCESS";
    public static readonly REFRESH_TOKEN_SUCCESS: string = "REFRESH_TOKEN_SUCCESS";
    public static readonly INSERT_SUCCESS: string = "INSERT_SUCCESS";
    public static readonly UPDATE_SUCCESS: string = "UPDATE_SUCCESS";
    public static readonly DELETE_SUCCESS: string = "DELETE_SUCCESS";
    public static readonly INSERT_ENTRIES_SUCCESS: string = "INSERT_ENTRIES_SUCCESS";
    public static readonly UPDATE_ENTRIES_SUCCESS: string = "UPDATE_ENTRIES_SUCCESS";
    public static readonly DELETE_ENTRIES_SUCCESS: string = "DELETE_ENTRIES_SUCCESS";
    public static readonly GET_ALL_SUCCESS: string = "GET_SUCCESS";
    public static readonly GET_BY_ID_SUCCESS: string = "GET_BY_ID_SUCCESS";
    public static readonly SEND_MAIL_SUCCESS: string = "SEND_MAIL_SUCCESS";
}

export class ConstStatusJson {
    public static readonly NOT_FOUND: string =  "NOT_FOUND";
    public static readonly UNAUTHORIZED: string =  "UNAUTHORIZED";
    public static readonly FORBIDDEN: string =  "FORBIDDEN";
    public static readonly CONFLICT: string =  "CONFLICT";
    public static readonly VALIDATIONS: string =  "VALIDATIONS";
    public static readonly TOO_MANY_REQUESTS: string =  "TOO_MANY_REQUESTS";
    public static readonly ERROR: string =  "ERROR";
    public static readonly SUCCESS: string =  "SUCCESS";
    public static readonly REGEX: string =  "REGEX";
    public static readonly SERVICE_UNAVAILABLE: string =  "SERVICE_UNAVAILABLE";
    public static readonly UNPROCESSABLE_ENTITY: string =  "UNPROCESSABLE_ENTITY";
    public static readonly BAD_GATEWAY: string =  "BAD_GATEWAY";
    public static readonly AI_UNAVAILABLE: string =  "AI_UNAVAILABLE";
    public static readonly PAYMENT_REQUIRED: string =  "PAYMENT_REQUIRED";
}

export class ConstMessagesJson {
    public static readonly DONT_EXISTS: string = "DONT_EXISTS";
    public static readonly ROUTE_DONT_EXISTS: string = "ROUTE_DONT_EXISTS";
    public static readonly DATA_BASE_ERROR: string = "DATA_BASE_ERROR";
    public static readonly LOGGING_MIDDLEWARE: string = "LOGGING_MIDDLEWARE";
    public static readonly ERROR_GENERAL: string = "ERROR_GENERAL";
    public static readonly REQUIRED_URL_PARAMS: string = "REQUIRED_URL_PARAMS";
    public static readonly INCOMPLETE_BODY_REQUEST: string = "INCOMPLETE_BODY_REQUEST";
    public static readonly INVALID_BODY_REQUEST: string = "INVALID_BODY_REQUEST";
    public static readonly REQUIRED_FIELDS: string = "REQUIRED_FIELDS";
    public static readonly INVALID_FIELDS: string = "INVALID_FIELDS";
    public static readonly INCOMPLETE_HEADER_REQUEST: string = "INCOMPLETE_HEADER_REQUEST";
    public static readonly INVALID_TOKEN: string = "INVALID_TOKEN";
    public static readonly INVALID_API_KEY: string = "INVALID_API_KEY";
    public static readonly REQUIRED_FILE: string = "REQUIRED_FILE";
    public static readonly ROLE_AUTH_ERROR: string = "ROLE_AUTH_ERROR";
    public static readonly ROLE_MODULE_ERROR: string = "ROLE_MODULE_ERROR";
    public static readonly THERE_ARE_NOT_INFO: string = "THERE_ARE_NOT_INFO";
    public static readonly EMAIL_NOT_EXISTS_ERROR: string = "EMAIL_NOT_EXISTS_ERROR";
    public static readonly USER_FAIL_LOGIN_ERROR: string = "USER_FAIL_LOGIN_ERROR";
    public static readonly USER_PASS_ERROR: string = "USER_PASS_ERROR";
    public static readonly RESET_PASSWORD: string = "RESET_PASSWORD";
    public static readonly EMAIL_SENT_SUCCESS: string = "EMAIL_SENT_SUCCESS";
    public static readonly REGISTER_CONFIRMATION_SUCCESSFUL: string = "REGISTER_CONFIRMATION_SUCCESSFUL";
    public static readonly EXPECTED_OBJECT_ARRAY: string = "EXPECTED_OBJECT_ARRAY";
    public static readonly TOO_MANY_REQUESTS: string = "TOO_MANY_REQUESTS";
    public static readonly INVALID_CREDENTIALS: string = "INVALID_CREDENTIALS";
    public static readonly RECOVERY_EMAIL_SENT: string = "RECOVERY_EMAIL_SENT";
    public static readonly UNAUTHORIZED_ITEM: string = "UNAUTHORIZED_ITEM";
    public static readonly MISSING_ID: string = "MISSING_ID";
    public static readonly ITEM_ERROR: string = "ITEM_ERROR";
    public static readonly REGISTER_EMAIL_SENT: string = "REGISTER_EMAIL_SENT";
    public static readonly ACCOUNT_LOCKED: string = "ACCOUNT_LOCKED";
    public static readonly SESSIONS_CLOSED: string = "SESSIONS_CLOSED";
    public static readonly SESSION_REQUIRED: string = "SESSION_REQUIRED";
    public static readonly SESSION_INVALID: string = "SESSION_INVALID";
    public static readonly FILE_NOT_FOUND: string = "FILE_NOT_FOUND";
    public static readonly INVALID_VECTOR: string = "INVALID_VECTOR";

    // Two-factor authentication (TOTP)
    public static readonly TWO_FACTOR_REQUIRED: string = "TWO_FACTOR_REQUIRED";
    public static readonly TWO_FACTOR_SETUP_REQUIRED: string = "TWO_FACTOR_SETUP_REQUIRED";
    public static readonly TWO_FACTOR_SETUP_STARTED: string = "TWO_FACTOR_SETUP_STARTED";
    public static readonly TWO_FACTOR_ENABLED: string = "TWO_FACTOR_ENABLED";
    public static readonly TWO_FACTOR_DISABLED: string = "TWO_FACTOR_DISABLED";
    public static readonly TWO_FACTOR_ALREADY_ENABLED: string = "TWO_FACTOR_ALREADY_ENABLED";
    public static readonly TWO_FACTOR_NOT_ENABLED: string = "TWO_FACTOR_NOT_ENABLED";
    public static readonly TWO_FACTOR_NOT_STARTED: string = "TWO_FACTOR_NOT_STARTED";
    public static readonly TWO_FACTOR_INVALID_CODE: string = "TWO_FACTOR_INVALID_CODE";
    public static readonly TWO_FACTOR_INVALID_CHALLENGE: string = "TWO_FACTOR_INVALID_CHALLENGE";
    public static readonly TWO_FACTOR_REQUIRED_BY_ROLE: string = "TWO_FACTOR_REQUIRED_BY_ROLE";
    public static readonly TWO_FACTOR_NOT_CONFIGURED: string = "TWO_FACTOR_NOT_CONFIGURED";

    // Social login (OAuth 2.0 / OpenID Connect)
    public static readonly OAUTH_PROVIDER_UNKNOWN: string = "OAUTH_PROVIDER_UNKNOWN";
    public static readonly OAUTH_INVALID_CODE: string = "OAUTH_INVALID_CODE";
    public static readonly OAUTH_LINK_STARTED: string = "OAUTH_LINK_STARTED";
    public static readonly OAUTH_UNLINKED: string = "OAUTH_UNLINKED";
    public static readonly OAUTH_LINK_CONFIRMED: string = "OAUTH_LINK_CONFIRMED";
    public static readonly OAUTH_LINK_SESSION_MISMATCH: string = "OAUTH_LINK_SESSION_MISMATCH";
    public static readonly OAUTH_PROVIDER_ALREADY_LINKED: string = "OAUTH_PROVIDER_ALREADY_LINKED";
    public static readonly OAUTH_IDENTITY_IN_USE: string = "OAUTH_IDENTITY_IN_USE";
    public static readonly OAUTH_ACCOUNT_DISABLED: string = "OAUTH_ACCOUNT_DISABLED";
    public static readonly OAUTH_INVALID_CLIENT_STATE: string = "OAUTH_INVALID_CLIENT_STATE";
    public static readonly OAUTH_NOT_LINKED: string = "OAUTH_NOT_LINKED";
    public static readonly OAUTH_LAST_LOGIN_METHOD: string = "OAUTH_LAST_LOGIN_METHOD";

    // Privacy (consents, export, account deletion)
    public static readonly REAUTHENTICATION_REQUIRED: string = "REAUTHENTICATION_REQUIRED";
    public static readonly ACCOUNT_DELETED: string = "ACCOUNT_DELETED";
    public static readonly CONSENT_GRANTED: string = "CONSENT_GRANTED";
    public static readonly CONSENT_REVOKED: string = "CONSENT_REVOKED";
    public static readonly CONSENT_TYPE_UNKNOWN: string = "CONSENT_TYPE_UNKNOWN";
    public static readonly CONSENTS_REQUIRED: string = "CONSENTS_REQUIRED";
    public static readonly PRIVACY_EXPORT_SUCCESS: string = "PRIVACY_EXPORT_SUCCESS";
    public static readonly INVALID_QUERY_PARAMS: string = "INVALID_QUERY_PARAMS";
    public static readonly UNKNOWN_ROLE: string = "UNKNOWN_ROLE";
    public static readonly AI_DISABLED: string = "AI_DISABLED";
    public static readonly REPORTS_DISABLED: string = "REPORTS_DISABLED";
    public static readonly SCHEDULES_DISABLED: string = "SCHEDULES_DISABLED";
    public static readonly OAUTH_DISABLED: string = "OAUTH_DISABLED";
    public static readonly OAUTH_PROVIDER_DISABLED: string = "OAUTH_PROVIDER_DISABLED";
    public static readonly OAUTH_PROVIDER_NOT_CONFIGURED: string = "OAUTH_PROVIDER_NOT_CONFIGURED";

    // Modules (tenshi/modules), payments without double charges and the UDC lists
    public static readonly MODULE_DISABLED: string = "MODULE_DISABLED";
    public static readonly PAYMENTS_DISABLED: string = "PAYMENTS_DISABLED";
    public static readonly WEBHOOKS_DISABLED: string = "WEBHOOKS_DISABLED";
    public static readonly IDEMPOTENCY_KEY_REQUIRED: string = "IDEMPOTENCY_KEY_REQUIRED";
    public static readonly IDEMPOTENCY_KEY_REUSED: string = "IDEMPOTENCY_KEY_REUSED";
    public static readonly UDC_TYPE_UNKNOWN: string = "UDC_TYPE_UNKNOWN";
    public static readonly UDC_METADATA_INVALID: string = "UDC_METADATA_INVALID";

    // The credits of the AI (module credits)
    public static readonly CREDITS_INSUFFICIENT: string = "CREDITS_INSUFFICIENT";
    public static readonly CREDITS_DISABLED: string = "CREDITS_DISABLED";
    public static readonly CACHE_CLEARED: string = "CACHE_CLEARED";
    public static readonly CACHE_NAMESPACE_NOT_FOUND: string = "CACHE_NAMESPACE_NOT_FOUND";
    public static readonly CACHE_INVALID_TAG: string = "CACHE_INVALID_TAG";

    // The runs of agents (module ai)
    public static readonly AI_RUN_STARTED: string = "AI_RUN_STARTED";
    public static readonly AI_RUN_CONTINUED: string = "AI_RUN_CONTINUED";
    public static readonly AI_RUN_CLOSED: string = "AI_RUN_CLOSED";
    public static readonly AI_RUN_CANCELED: string = "AI_RUN_CANCELED";
    public static readonly AI_RUN_CANCEL_REQUESTED: string = "AI_RUN_CANCEL_REQUESTED";
    public static readonly AI_RUN_NOT_PAUSED: string = "AI_RUN_NOT_PAUSED";
    public static readonly AI_RUN_FINISHED: string = "AI_RUN_FINISHED";
    public static readonly AI_RUN_NO_CREDITS: string = "AI_RUN_NO_CREDITS";
    public static readonly AI_RUNS_NEED_QUEUE: string = "AI_RUNS_NEED_QUEUE";
    public static readonly AI_RUN_UNKNOWN_AGENT: string = "AI_RUN_UNKNOWN_AGENT";
    public static readonly AI_RUN_PAUSED_BUDGET: string = "AI_RUN_PAUSED_BUDGET";
    public static readonly AI_RUN_PAUSED_RUN_CAP: string = "AI_RUN_PAUSED_RUN_CAP";
    public static readonly AI_RUN_NOT_FAILED: string = "AI_RUN_NOT_FAILED";
    public static readonly AI_RUN_RETRIED: string = "AI_RUN_RETRIED";
    public static readonly AI_MODEL_NOT_FIT: string = "AI_MODEL_NOT_FIT";
    public static readonly AI_EXAM_STARTED: string = "AI_EXAM_STARTED";
    public static readonly AI_RUN_PAUSED_NO_CREDITS: string = "AI_RUN_PAUSED_NO_CREDITS";
    public static readonly AI_RUN_PAUSED_CAP: string = "AI_RUN_PAUSED_CAP";
    public static readonly AI_RUN_PAUSED_APPROVAL: string = "AI_RUN_PAUSED_APPROVAL";
    public static readonly AI_RUN_PAUSED_LIMIT: string = "AI_RUN_PAUSED_LIMIT";
    public static readonly AI_RUN_PAUSED_USER: string = "AI_RUN_PAUSED_USER";
    public static readonly AI_RUN_PAUSED_STALLED: string = "AI_RUN_PAUSED_STALLED";

    // Large files (module uploads)
    public static readonly UPLOADS_DISABLED: string = "UPLOADS_DISABLED";
    public static readonly SIGNED_URL_INVALID: string = "SIGNED_URL_INVALID";
    public static readonly SIGNED_URL_EXPIRED: string = "SIGNED_URL_EXPIRED";

    // The contract of the API (module openapi)
    public static readonly OPENAPI_NOT_SERVED: string = "OPENAPI_NOT_SERVED";
    public static readonly OPENAPI_DISABLED: string = "OPENAPI_DISABLED";
    public static readonly OPENAPI_FILE_MISSING: string = "OPENAPI_FILE_MISSING";
    public static readonly SWAGGER_UI_MISSING: string = "SWAGGER_UI_MISSING";

    // Embeddings and RAG (modules embeddings and rag)
    public static readonly EMBEDDINGS_DISABLED: string = "EMBEDDINGS_DISABLED";
    public static readonly EMBEDDINGS_REINDEX_STARTED: string = "EMBEDDINGS_REINDEX_STARTED";
    public static readonly EMBEDDINGS_REINDEX_RUNNING: string = "EMBEDDINGS_REINDEX_RUNNING";
    public static readonly RAG_DISABLED: string = "RAG_DISABLED";
    public static readonly RAG_DOCUMENT_QUEUED: string = "RAG_DOCUMENT_QUEUED";
    public static readonly RAG_DOCUMENT_UNCHANGED: string = "RAG_DOCUMENT_UNCHANGED";
    public static readonly RAG_NOT_FOUND: string = "RAG_NOT_FOUND";

    // The registry of versioned prompts (module prompts)
    public static readonly PROMPTS_DISABLED: string = "PROMPTS_DISABLED";
    public static readonly PROMPT_NOT_FOUND: string = "PROMPT_NOT_FOUND";
    public static readonly PROMPT_CREATED: string = "PROMPT_CREATED";
    public static readonly PROMPT_UPDATED: string = "PROMPT_UPDATED";
    public static readonly PROMPT_VERSION_CREATED: string = "PROMPT_VERSION_CREATED";
    public static readonly PROMPT_VERSION_UPDATED: string = "PROMPT_VERSION_UPDATED";
    public static readonly PROMPT_VERSION_PUBLISHED: string = "PROMPT_VERSION_PUBLISHED";
    public static readonly PROMPT_VERSION_ARCHIVED: string = "PROMPT_VERSION_ARCHIVED";
    public static readonly PROMPT_ACTIVATED: string = "PROMPT_ACTIVATED";
    public static readonly PROMPT_ROLLED_BACK: string = "PROMPT_ROLLED_BACK";
    public static readonly PROMPT_EXPERIMENT_STARTED: string = "PROMPT_EXPERIMENT_STARTED";
    public static readonly PROMPT_EXPERIMENT_STOPPED: string = "PROMPT_EXPERIMENT_STOPPED";
    public static readonly PROMPT_RENDERED: string = "PROMPT_RENDERED";

    // The Model Context Protocol: Tenshi as an MCP server and as an MCP client (module mcp)
    public static readonly MCP_DISABLED: string = "MCP_DISABLED";
    public static readonly MCP_TOOLS: string = "MCP_TOOLS";
    public static readonly MCP_TOKEN_CREATED: string = "MCP_TOKEN_CREATED";
    public static readonly MCP_TOKEN_REVOKED: string = "MCP_TOKEN_REVOKED";
    public static readonly MCP_TOKEN_NOT_FOUND: string = "MCP_TOKEN_NOT_FOUND";
    public static readonly MCP_SERVER_NOT_FOUND: string = "MCP_SERVER_NOT_FOUND";
    public static readonly MCP_SERVER_CREATED: string = "MCP_SERVER_CREATED";
    public static readonly MCP_SERVER_UPDATED: string = "MCP_SERVER_UPDATED";
    public static readonly MCP_SERVER_DELETED: string = "MCP_SERVER_DELETED";
    public static readonly MCP_SERVER_SYNCED: string = "MCP_SERVER_SYNCED";
    public static readonly MCP_NOT_CONFIGURED: string = "MCP_NOT_CONFIGURED";

    // Roles and permissions in the database, sessions
    public static readonly PERMISSION_SCOPE_UNSUPPORTED: string = "PERMISSION_SCOPE_UNSUPPORTED";
    public static readonly LAST_SUPER_ADMIN: string = "LAST_SUPER_ADMIN";
    public static readonly ROLE_RULE_FORBIDDEN: string = "ROLE_RULE_FORBIDDEN";
    public static readonly ROLE_NOT_FOUND: string = "ROLE_NOT_FOUND";
    public static readonly ROLE_IN_USE: string = "ROLE_IN_USE";
    public static readonly ROLE_CODE_TAKEN: string = "ROLE_CODE_TAKEN";
    public static readonly ROLE_CREATED: string = "ROLE_CREATED";
    public static readonly ROLE_UPDATED: string = "ROLE_UPDATED";
    public static readonly ROLE_DELETED: string = "ROLE_DELETED";
    public static readonly ROLE_PERMISSIONS_UPDATED: string = "ROLE_PERMISSIONS_UPDATED";
    public static readonly USER_ROLE_CHANGED: string = "USER_ROLE_CHANGED";
    public static readonly MY_PERMISSIONS: string = "MY_PERMISSIONS";
    public static readonly SESSION_NOT_FOUND: string = "SESSION_NOT_FOUND";
    public static readonly SESSION_REVOKED: string = "SESSION_REVOKED";
    public static readonly SESSIONS_REVOKED: string = "SESSIONS_REVOKED";
    public static readonly LOGIN_REPORT: string = "LOGIN_REPORT";
    public static readonly LOGIN_REPORT_RANGE: string = "LOGIN_REPORT_RANGE";

    // Multi-tenant: organizations, members and invitations
    public static readonly TENANT_REQUIRED: string = "TENANT_REQUIRED";
    public static readonly ORGANIZATIONS_SINGLE_MODE: string = "ORGANIZATIONS_SINGLE_MODE";
    public static readonly ROLE_NOT_ORG_ASSIGNABLE: string = "ROLE_NOT_ORG_ASSIGNABLE";
    // A role of the people of a company given to an account of the platform (multi-tenant)
    public static readonly ROLE_ONLY_INSIDE_A_COMPANY: string = "ROLE_ONLY_INSIDE_A_COMPANY";
    public static readonly ORG_ASSIGNABLE_SUPER_ADMIN_ONLY: string = "ORG_ASSIGNABLE_SUPER_ADMIN_ONLY";
    public static readonly ROLES_KEEP_CLIENT_PERMISSIONS: string = "ROLES_KEEP_CLIENT_PERMISSIONS";
    public static readonly ORGANIZATION_CREATED: string = "ORGANIZATION_CREATED";
    public static readonly ORGANIZATION_UPDATED: string = "ORGANIZATION_UPDATED";
    public static readonly ORGANIZATION_BRANDING: string = "ORGANIZATION_BRANDING";
    public static readonly ORGANIZATION_BRANDING_UPDATED: string = "ORGANIZATION_BRANDING_UPDATED";
    public static readonly SUBSCRIPTION_COVERED_BY_AGENCY: string = "SUBSCRIPTION_COVERED_BY_AGENCY";
    public static readonly AGENCY_CLIENTS: string = "AGENCY_CLIENTS";
    public static readonly AGENCY_CLIENT_CREATED: string = "AGENCY_CLIENT_CREATED";
    public static readonly AGENCY_OVERVIEW: string = "AGENCY_OVERVIEW";
    public static readonly AGENCY_RULES: string = "AGENCY_RULES";
    public static readonly AGENCY_RULE_SAVED: string = "AGENCY_RULE_SAVED";
    public static readonly AGENCY_RULE_REMOVED: string = "AGENCY_RULE_REMOVED";
    public static readonly AGENCY_ASSIGNMENTS: string = "AGENCY_ASSIGNMENTS";
    public static readonly AGENCY_POSSIBLE_OWNERS: string = "AGENCY_POSSIBLE_OWNERS";
    public static readonly AGENCY_ASSIGNMENT_ADDED: string = "AGENCY_ASSIGNMENT_ADDED";
    public static readonly AGENCY_ASSIGNMENT_REMOVED: string = "AGENCY_ASSIGNMENT_REMOVED";
    public static readonly AGENCY_CLIENT_TRANSFERRED: string = "AGENCY_CLIENT_TRANSFERRED";
    public static readonly AGENCY_CLIENT_PAUSED: string = "AGENCY_CLIENT_PAUSED";
    public static readonly ORGANIZATION_CONSOLE_MEMBERS: string = "ORGANIZATION_CONSOLE_MEMBERS";
    public static readonly AGENCY_CLIENT_RESUMED: string = "AGENCY_CLIENT_RESUMED";
    public static readonly AGENCY_ACCESS: string = "AGENCY_ACCESS";
    public static readonly AGENCY_ACCESS_UPDATED: string = "AGENCY_ACCESS_UPDATED";
    public static readonly AGENCY_ACCESS_REMOVED: string = "AGENCY_ACCESS_REMOVED";
    public static readonly MY_CLIENT_WORKSPACES: string = "MY_CLIENT_WORKSPACES";
    public static readonly INVITATION_AGENCY_MEMBER: string = "INVITATION_AGENCY_MEMBER";
    public static readonly ORGANIZATION_BRANDING_PUBLIC: string = "ORGANIZATION_BRANDING_PUBLIC";
    public static readonly ORGANIZATION_DOMAIN_SAVED: string = "ORGANIZATION_DOMAIN_SAVED";
    public static readonly ORGANIZATION_DOMAIN_VERIFIED: string = "ORGANIZATION_DOMAIN_VERIFIED";
    public static readonly ORGANIZATION_DOMAIN_NOT_VERIFIED: string = "ORGANIZATION_DOMAIN_NOT_VERIFIED";
    public static readonly ORGANIZATION_DOMAIN_REMOVED: string = "ORGANIZATION_DOMAIN_REMOVED";
    public static readonly TLS_ALLOWED: string = "TLS_ALLOWED";
    public static readonly ORGANIZATION_CLOSED: string = "ORGANIZATION_CLOSED";
    public static readonly ORGANIZATION_CLOSING_SCHEDULED: string = "ORGANIZATION_CLOSING_SCHEDULED";
    public static readonly ORGANIZATION_CLOSING_CANCELED: string = "ORGANIZATION_CLOSING_CANCELED";
    public static readonly ORGANIZATION_CLOSE_PREVIEW: string = "ORGANIZATION_CLOSE_PREVIEW";
    public static readonly ORGANIZATION_CLOSING_ALREADY: string = "ORGANIZATION_CLOSING_ALREADY";
    public static readonly ORGANIZATION_CLOSING_NONE: string = "ORGANIZATION_CLOSING_NONE";
    public static readonly ORGANIZATION_SWITCHED: string = "ORGANIZATION_SWITCHED";
    public static readonly MY_ORGANIZATIONS: string = "MY_ORGANIZATIONS";
    public static readonly MY_INVITATIONS: string = "MY_INVITATIONS";
    public static readonly ORGANIZATION_MEMBER_ADDED: string = "ORGANIZATION_MEMBER_ADDED";
    public static readonly ORGANIZATION_MEMBER_UPDATED: string = "ORGANIZATION_MEMBER_UPDATED";
    public static readonly ORGANIZATION_MEMBER_REMOVED: string = "ORGANIZATION_MEMBER_REMOVED";
    public static readonly ORGANIZATION_ROLE_CREATED: string = "ORGANIZATION_ROLE_CREATED";
    public static readonly ORGANIZATION_ROLE_UPDATED: string = "ORGANIZATION_ROLE_UPDATED";
    public static readonly ORGANIZATION_ROLE_RESET: string = "ORGANIZATION_ROLE_RESET";
    public static readonly ORGANIZATION_ROLE_DELETED: string = "ORGANIZATION_ROLE_DELETED";
    public static readonly ORGANIZATION_INVITATION_CREATED: string = "ORGANIZATION_INVITATION_CREATED";
    public static readonly ORGANIZATION_INVITATION_REVOKED: string = "ORGANIZATION_INVITATION_REVOKED";
    public static readonly ORGANIZATION_INVITATION_ACCEPTED: string = "ORGANIZATION_INVITATION_ACCEPTED";
    public static readonly ORGANIZATION_INVITATION_RESENT: string = "ORGANIZATION_INVITATION_RESENT";
    public static readonly INVITATION_PREVIEW: string = "INVITATION_PREVIEW";
    public static readonly INVITATION_NOT_FOUND: string = "INVITATION_NOT_FOUND";
    public static readonly INVITATION_USED: string = "INVITATION_USED";
    public static readonly INVITATION_REVOKED: string = "INVITATION_REVOKED";
    public static readonly INVITATION_EXPIRED: string = "INVITATION_EXPIRED";
    public static readonly INVITATION_OTHER_EMAIL: string = "INVITATION_OTHER_EMAIL";
    public static readonly INVITATION_NOT_PENDING: string = "INVITATION_NOT_PENDING";
    public static readonly INVITATION_RESEND_LIMIT: string = "INVITATION_RESEND_LIMIT";
    public static readonly INVITED_ALREADY_MEMBER: string = "INVITED_ALREADY_MEMBER";
    public static readonly INVITED_ALREADY_INVITED: string = "INVITED_ALREADY_INVITED";
    public static readonly YOU_ALREADY_MEMBER: string = "YOU_ALREADY_MEMBER";
    public static readonly ORGANIZATION_IS_CLOSED: string = "ORGANIZATION_IS_CLOSED";
    public static readonly ORGANIZATION_IS_SUSPENDED: string = "ORGANIZATION_IS_SUSPENDED";
    public static readonly ORGANIZATION_SUSPENDED: string = "ORGANIZATION_SUSPENDED";
    public static readonly ORGANIZATION_REACTIVATED: string = "ORGANIZATION_REACTIVATED";
    public static readonly ORGANIZATION_ALREADY_SUSPENDED: string = "ORGANIZATION_ALREADY_SUSPENDED";
    public static readonly ORGANIZATION_NOT_SUSPENDED: string = "ORGANIZATION_NOT_SUSPENDED";
    public static readonly ORGANIZATION_DETAIL: string = "ORGANIZATION_DETAIL";
    public static readonly SUPPORT_SESSION_STARTED: string = "SUPPORT_SESSION_STARTED";
    public static readonly SUPPORT_SESSION_ENDED: string = "SUPPORT_SESSION_ENDED";
    public static readonly SUPPORT_VISITS: string = "SUPPORT_VISITS";
    public static readonly SUPPORT_READ_ONLY: string = "SUPPORT_READ_ONLY";
    public static readonly SUPPORT_NOT_ALLOWED: string = "SUPPORT_NOT_ALLOWED";
    public static readonly SUPPORT_VISIT_ENDED: string = "SUPPORT_VISIT_ENDED";
    public static readonly SESSION_ORGANIZATION_SUSPENDED: string = "SESSION_ORGANIZATION_SUSPENDED";
    public static readonly SESSION_ORGANIZATION_CLOSED: string = "SESSION_ORGANIZATION_CLOSED";
    public static readonly SESSION_WORKSPACE_PAUSED: string = "SESSION_WORKSPACE_PAUSED";
    public static readonly WORKSPACE_PAUSED: string = "WORKSPACE_PAUSED";
    public static readonly WORKSPACE_NOT_PAUSED: string = "WORKSPACE_NOT_PAUSED";
    public static readonly ACCOUNT_NOT_CONFIRMED: string = "ACCOUNT_NOT_CONFIRMED";
    public static readonly ACCOUNT_SUSPENDED: string = "ACCOUNT_SUSPENDED";
    public static readonly CAPABILITIES_SUCCESS: string = "CAPABILITIES_SUCCESS";
    public static readonly CONFIRMATION_EMAIL_SENT: string = "CONFIRMATION_EMAIL_SENT";
    public static readonly CURRENT_PASSWORD_WRONG: string = "CURRENT_PASSWORD_WRONG";
    public static readonly EMAIL_CHANGE_CANCELED: string = "EMAIL_CHANGE_CANCELED";
    public static readonly RESET_LINK_VALID: string = "RESET_LINK_VALID";
    public static readonly EMAIL_CHANGE_LINK_INVALID: string = "EMAIL_CHANGE_LINK_INVALID";
    public static readonly EMAIL_CHANGE_REQUESTED: string = "EMAIL_CHANGE_REQUESTED";
    public static readonly EMAIL_CHANGE_SAME: string = "EMAIL_CHANGE_SAME";
    public static readonly EMAIL_CHANGED: string = "EMAIL_CHANGED";
    public static readonly EMAIL_IN_USE: string = "EMAIL_IN_USE";
    public static readonly EMAIL_SUBSCRIPTION_STATE: string = "EMAIL_SUBSCRIPTION_STATE";
    public static readonly EMAIL_UNDELIVERABLE: string = "EMAIL_UNDELIVERABLE";
    public static readonly EMAIL_UNSUBSCRIBE_LINK_INVALID: string = "EMAIL_UNSUBSCRIBE_LINK_INVALID";
    public static readonly EMAIL_WEBHOOK_INVALID: string = "EMAIL_WEBHOOK_INVALID";
    public static readonly EMAIL_WEBHOOK_NOT_CONFIGURED: string = "EMAIL_WEBHOOK_NOT_CONFIGURED";
    public static readonly EMAIL_WEBHOOK_RECEIVED: string = "EMAIL_WEBHOOK_RECEIVED";
    public static readonly EMAIL_WEBHOOK_UNKNOWN: string = "EMAIL_WEBHOOK_UNKNOWN";
    public static readonly MY_CONTEXT: string = "MY_CONTEXT";
    public static readonly ORGANIZATION_OWNERSHIP_TRANSFERRED: string = "ORGANIZATION_OWNERSHIP_TRANSFERRED";
    public static readonly PASSWORD_CHANGED: string = "PASSWORD_CHANGED";
    public static readonly PASSWORD_POLICY_SUCCESS: string = "PASSWORD_POLICY_SUCCESS";
    public static readonly PASSWORD_SAME_AS_CURRENT: string = "PASSWORD_SAME_AS_CURRENT";
    public static readonly PROFILE_NO_FIELDS: string = "PROFILE_NO_FIELDS";
    public static readonly REGISTRATION_DISABLED: string = "REGISTRATION_DISABLED";
    public static readonly TOO_MANY_SESSIONS: string = "TOO_MANY_SESSIONS";
}

export class ConstMessages {
    //Init variables
    public static readonly INIT_MIDDLEWARE: string = "Initialize Middleware: ";
    public static readonly INIT_JWT: string = "Initialize JWT Service";
    public static readonly INIT_DATASOURCE: string = "Data Source has been initialized!";

    //general errors
    public static readonly ERROR_PARSING_DEVIDE_INFO: string = "Error parsing device-info: ";
    public static readonly ERROR_NOT_HAVE_IS_DELETED: string = "Entity does not have an 'is_deleted' property.";
    public static readonly DEPRECATED_REFRESH_ROUTE: string = "GET /refresh_token/:refreshToken is deprecated: use POST /auth/refresh_token with { \"refresh_token\": \"...\" } in the body.";
}

export class ConstGeneral {
    //HEADERS
    public static readonly HEADER_TYPE: string = "Content-Type";
    public static readonly HEADER_HTML: string = "text/html";
    public static readonly HEADER_JSON: string = "application/json; charset=utf-8";
    public static readonly HEADER_AUTH: string = "authorization";
    public static readonly HEADER_API_KEY: string = "x-api-key";
    public static readonly HEADER_X_FORWARDED_FOR: string = "x-forwarded-for";
    public static readonly HEADER_DEVICE_INFO: string = "device-info";
    public static readonly HEADER_LANGUAGE: string = "accept-language";

    //DB FIELDS
    public static readonly USER_ID: string = "user_id";
    public static readonly CODE: string = "code";
    public static readonly ID: string = "id";

    //JSON
    public static readonly MESSAGES_JSON: string = "tenshi/data/json/messages.json";
    public static readonly DYNAMIC_MESSAGES_JSON: string = "../../src/data/json/messages.json";

    //ACTION
    public static readonly SEND_MAIL: string = "SEND_MAIL";
}


export class ConstLogs {
   
    public static readonly LOG_ERROR: string = "ERROR";
    public static readonly SERVER: string = "SERVER";
    public static readonly BACKEND: string = "BACKEND";
    public static readonly TRACKING: string = "TRACKING";
    public static readonly LOGIN_TRACKING: string = "LoginTracking";
    public static readonly JOB: string = "JOB";
}



export class ConstRegex {
    public static readonly EMAIL_REGEX: string = "EMAIL_REGEX";
    public static readonly DESCRIPTION_REGEX: string = "DESCRIPTION_REGEX";
    public static readonly PASSWORD_REQUIRED_REGEX: string = "PASSWORD_REQUIRED_REGEX";
    public static readonly LANGUAGE_MAX_LENGHT_REGEX: string = "LANGUAGE_MAX_LENGHT_REGEX";
}


export class ConstUrls{
    public static readonly ACTIVE_USER: string = "active_user/";
    public static readonly CONFIRMATION_REGISTER: string = "confirmation_register/";
    public static readonly FORGOT_PASSWORD_VERIFICATION: string = "verify_forgot_password/";
}

export class ConstTemplate{
    public static readonly REGISTER_EMAIL: string = "registerEmail";
    public static readonly REGISTER_EXISTING_EMAIL: string = "registerExistingEmail";
    public static readonly RECOVER_USER_EMAIL: string = "recoverUserByEmail";
    public static readonly FORGOT_PASSWORD_EMAIL: string = "forgotPasswordEmail";
    public static readonly GENERIC_TEMPLATE_EMAIL: string = "notificationEmail";
    public static readonly NEWS_EMAIL: string = "newsEmail";
    public static readonly WELCOME_EMAIL: string = "welcomeEmail";
    public static readonly ACCOUNT_CREATED_BY_ADMIN_EMAIL: string = "accountCreatedByAdminEmail";
    public static readonly TWO_FACTOR_ENABLED_EMAIL: string = "twoFactorEnabledEmail";
    public static readonly TWO_FACTOR_DISABLED_EMAIL: string = "twoFactorDisabledEmail";
    public static readonly RECOVERY_CODES_REGENERATED_EMAIL: string = "recoveryCodesRegeneratedEmail";
    public static readonly ACCOUNT_LOCKED_EMAIL: string = "accountLockedEmail";
    public static readonly NEW_DEVICE_LOGIN_EMAIL: string = "newDeviceLoginEmail";
    public static readonly OAUTH_LINKED_EMAIL: string = "oauthLinkedEmail";
    public static readonly ACCOUNT_DELETED_EMAIL: string = "accountDeletedEmail";
    public static readonly DATA_EXPORT_READY_EMAIL: string = "dataExportReadyEmail";
    public static readonly ORGANIZATION_INVITATION_EMAIL: string = "organizationInvitationEmail";
    public static readonly ACTIVE_ACCOUNT_PAGE: string = "activeAccountPage";
    public static readonly EMAIL_CHANGE_CONFIRM_EMAIL: string = "emailChangeConfirmEmail";
    public static readonly EMAIL_CHANGE_REQUESTED_EMAIL: string = "emailChangeRequestedEmail";
    public static readonly EMAIL_CHANGED_EMAIL: string = "emailChangedEmail";
    public static readonly PASSWORD_CHANGED_EMAIL: string = "passwordChangedEmail";
}
