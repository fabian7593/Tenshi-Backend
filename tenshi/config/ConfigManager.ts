/*
    The configuration of Tenshi: the types of tenshi-config.json, its defaults, the TENSHI_* overrides,
    the validation of unsafe values and the singleton every module reads it from.
*/
import { ProjectText, readProjectText } from "tenshi/i18n/ProjectTexts";
import { allowedIntervalMinutes } from "tenshi/jobs/JobInterval";
import fs from 'fs';
import path from 'path';
import { applyInPlace, changedKeys, missingRequiredKey, parseCandidate, restartKeysOf } from 'tenshi/config/ConfigReload';
import { loadEnvironment } from 'tenshi/config/EnvFile';

type DBType = "mysql" | "mariadb" | "postgres" | "mssql" ;

interface CompanyConfig {
    NAME: string;
    LOGO: string;
    BACKEND_HOST: string;
    FRONT_END_HOST: string;
    LOGIN_URL: string;
    RESET_PASSWORD_URL: string;
    MAIN_COLOR: string;
    BACKGROUND_COLOR: string;
    LANDING_PAGE: string;
}

interface HttpRequestConfig {
    PAGE_SIZE: number;
    PAGE_OFFSET: number;
    /**
     * Routes that do not need a JWT. Each entry is a route as it is written in the code
     * ("/auth/login", "/refresh_token/:refreshToken") or the same route without its
     * parameters ("/refresh_token"). Entries ending in "/*" open every route below them.
     * See tenshi/middlewares/PublicRoutes.ts.
     */
    REQUEST_WITHOUT_JWT: string[];
    /** Routes that do not need the x-api-key header (same format as REQUEST_WITHOUT_JWT). */
    REQUEST_WITHOUT_API_KEY: string[];
}

interface RateLimitConfig {
    /** false = no limit */
    ENABLED: boolean;
    /**
     * Where the counters live: "memory" (default, one process) or "database" (table
     * tenshi_rate_limits of the same database, shared by every process of a cluster).
     */
    STORE?: "memory" | "database";
    /** Requests allowed per client IP within the window */
    MAX_REQUESTS: number;
    /** Window length in seconds */
    WINDOW_SECONDS: number;
    /**
     * Do not count loopback/private/unknown addresses (a reverse proxy without TRUST_PROXY).
     * Leave it false and set SERVER.TRUST_PROXY when the app runs behind a proxy.
     */
    SKIP_PRIVATE_IPS?: boolean;
}

interface CorsConfig {
    /** "enforce" (default): only ALLOWED_ORIGINS get CORS headers. "observe": answers every origin (migration aid only). */
    MODE?: "enforce" | "observe";
    /** Exact origins: scheme + host + port, without path ("http://localhost:4200") */
    ALLOWED_ORIGINS: string[];
    ALLOW_CREDENTIALS?: boolean;
}

interface ServerConfig {
    PORT: number;
    SECRET_API_KEY: string;
    VALIDATE_API_KEY: boolean;
    IS_DEBUGGING: boolean;
    FAIL_LOGIN_MAX_NUMBER: number;
    DEFAULT_LANGUAGE: string;
    FORMAT_DATE: string;
    IN_MAINTENANCE: boolean;
    /** Role code of the super administrator (the system role super_admin of the database) */
    SUPER_ADMIN_ROLE: string;
    /** Express "trust proxy" setting: false, true, a hop count, "loopback", a subnet list... */
    TRUST_PROXY: boolean | number | string | string[];
    /** Security headers with helmet (independent of IS_DEBUGGING) */
    ENABLE_HELMET: boolean;
    RATE_LIMIT: RateLimitConfig;
    /** 3.1.27: the sign-in, the registration and the recovery of a password, per client IP and on top of RATE_LIMIT */
    SIGN_IN_RATE_LIMIT: RouteLimitConfig;
    CORS: CorsConfig;
    /** Largest page a client can ask for with ?size= (the generic get_all routes). */
    MAX_PAGE_SIZE: number;
    /**
     * Minutes an account stays locked after FAIL_LOGIN_MAX_NUMBER wrong passwords; then it unlocks
     * by itself. 0 = it stays locked until the user recovers the account (recover_user link).
     */
    FAIL_LOGIN_LOCK_MINUTES: number;
    /** The most a graceful shutdown waits for the requests in course (then it exits anyway). */
    SHUTDOWN_TIMEOUT_MS: number;
    /** Optional: the real client IP sent by a trusted front server (see tenshi/utils/trustedClientIp.ts). */
    TRUSTED_CLIENT_IP?: TrustedClientIpConfig;
    /** Optional: extra API keys limited to some routes (see tenshi/utils/apiKeyUtils.ts). */
    SCOPED_API_KEYS?: ScopedApiKeyConfig[];
    /**
     * The API keys of the clients (2.1): one for the web and one for each mobile app, so one can be turned off without
     * touching the others. Only the SHA-256 of each key is stored (npm run tenshi apikey create). SECRET_API_KEY still works
     * as one more key. See tenshi/utils/apiKeyUtils.ts.
     */
    API_KEYS?: ApiKeyConfig[];
    /**
     * true (default) = the configuration file is watched and applied without a
     * restart (see ConfigManager.reload). Changing this key itself needs a restart.
     */
    CONFIG_HOT_RELOAD: boolean;
}

export interface TrustedClientIpConfig {
    /** false (default) = the header is ignored */
    ENABLED: boolean;
    /** Header with the client IP sent by the trusted server */
    HEADER: string;
    /** Header with the key that proves the request comes from the trusted server */
    PROXY_KEY_HEADER: string;
    /** The key of the trusted server (a secret) */
    PROXY_KEY: string;
}

/** One key of SERVER.API_KEYS (the value of the key is never stored: only its hash). */
export interface ApiKeyConfig {
    /** What the logs and the audit keep to say which key was used ("web", "ios-app") */
    id: string;
    /** A name for people ("Web of the company") */
    name: string;
    /** The SHA-256 of the key, 64 hex characters */
    hash: string;
    /** false = the key is turned off (it is refused) */
    enabled: boolean;
}

export interface ScopedApiKeyConfig {
    /** A name for the logs ("partner-web") */
    NAME: string;
    /** The key (a secret) */
    KEY: string;
    /** Routes it opens: exact paths or prefixes ending in "/*" */
    ROUTES: string[];
}

interface DbConfig {
    PORT: number;
    HOST: string;
    USER: string;
    PASSWORD: string;
    NAME: string;
    /** Connections of the pool of this process (TypeORM and the raw SQL adapters share it). */
    CONNECTION_LIMIT: number;
    TYPE: DBType;
    /**
     * true = TypeORM changes the schema to match the entities at startup (development only, it can
     * drop columns). false (default) = the schema is built by the migrations.
     */
    SYNCHRONIZE: boolean;
    /** true = the pending migrations run when the app connects (one process at a time). Default false. */
    MIGRATIONS_RUN: boolean;
    /**
     * Times a transaction is tried again after a deadlock or a lock wait timeout (default 2, at most
     * 10; 0 = never). Read on every transaction (no restart needed).
     */
    TRANSACTION_RETRIES: number;
    /** Base pause before trying a transaction again, in ms (it grows with each try). Default 50 */
    TRANSACTION_RETRY_DELAY_MS: number;
}

/** The simple lists of the module udc (table units_dynamic_central). */
export interface UdcConfig {
    /**
     * The types the application adds to the ones its modules declare (defineModule udcLists or udcTypes): a
     * list row must have one of them, or no type. Read on every request.
     */
    TYPES: string[];
    /** Seconds the lists (GET /udc/get_all) are kept in the cache; 0 = every request reads the database */
    CACHE_SECONDS: number;
}

interface JwtTokenConfig {
    EXPIRE: string | null;
    SECRET_KEY: string;
}

interface RefreshTokenConfig extends JwtTokenConfig {
    /**
     * true = every POST /auth/refresh_token answers a new refresh token and the old one stops working; using an
     * old one again closes the whole session (reuse detection). On by default (OWASP): the client must save the
     * new refresh token of every answer. false = the refresh token stays the same until it expires (for apps
     * that come from 1.x and do not save the new token yet).
     */
    ROTATE: boolean;
    /**
     * Seconds after a rotation in which the token that was just replaced is still accepted ONCE MORE and answers the
     * same successor (two instances of a web refreshing at the same moment). 0 = strict: any reuse closes the session.
     * Default 10, at most 60. After the window a reuse closes the whole session.
     */
    REUSE_GRACE_SECONDS: number;
}

interface JwtConfig {
    MAIN_TOKEN: JwtTokenConfig;
    REFRESH_TOKEN: RefreshTokenConfig;
    FORGOT_PASS_TOKEN: JwtTokenConfig;
    REGISTER_TOKEN: JwtTokenConfig;
    /**
     * Where logout, "close all sessions" and password resets are remembered: "database" (default,
     * shared by every process and kept across restarts) or "memory" (one process only).
     */
    REVOCATION_STORE: "database" | "memory";
    /** Seconds a process may reuse what it read about the sessions of a user (0 = always ask the database). */
    REVOCATION_CACHE_SECONDS: number;
}

interface GeneralFileConfig {
    MAX_FILE_SIZE: number;
}

interface AwsConfig {
    BUCKET_NAME: string;
    REGION: string;
    ACCESS_KEY: string;
    SECRET_ACCESS_KEY: string;
    PUBLIC_FOLDER: string;
    MINUTES_LIMIT_PRIVATE_FILE: number;
    /** Optional endpoint of an S3-compatible service (MinIO, R2...). Empty = AWS. */
    ENDPOINT?: string;
    /** Path-style URLs (http://host/bucket/key), needed by most S3-compatible services */
    FORCE_PATH_STYLE?: boolean;
}

interface LocalStorageConfig {
    /** Folder of the files (relative to the project folder, or absolute). Never inside a public web folder. */
    PATH: string;
}

interface FileStorageConfig {
    /** "local" (default, a folder of this server) or "s3" (AWS S3 or a compatible service) */
    PROVIDER: "local" | "s3";
    GENERAL: GeneralFileConfig;
    LOCAL: LocalStorageConfig;
    AWS: AwsConfig;
}

interface VectorConfig {
    /** Dimensions of the vectors of the sample module (they come from the app's embedding model). */
    DIMENSIONS: number;
    /** Distance of the vector index: "cosine" or "euclidean" */
    DISTANCE: "cosine" | "euclidean";
    /** M of the MariaDB vector index (3..200; more = better recall, bigger index) */
    M: number;
    /** Largest number of neighbours one search can ask for */
    MAX_LIMIT: number;
}

/** The files of the local embedding model (EMBEDDINGS.LOCAL): an ONNX model with its tokenizer. */
export interface LocalEmbeddingsConfig {
    /** The name of the model, saved with every vector (a new name re-indexes everything) */
    MODEL: string;
    /** The folder with the model files (relative to the project, or absolute): never downloaded by itself */
    PATH: string;
    /** The ONNX file inside PATH */
    MODEL_FILE: string;
    /** The numbers of each vector the model gives */
    DIMENSIONS: number;
    /** Tokens read of each text (longer texts are cut: a chunk should fit) */
    MAX_TOKENS: number;
    /** Written before every question and every document (models such as e5 need "query: " and "passage: ") */
    QUERY_PREFIX: string;
    DOCUMENT_PREFIX: string;
    /** Threads of the ONNX runtime (0 = its default) */
    THREADS: number;
}

/**
 * The embeddings (module embeddings): the vectors of the RAG and of the semantic matcher.
 *
 *   PROVIDER "local" (default)  free and private: the texts never leave this server. An ONNX model
 *                               runs inside Node (optional packages onnxruntime-node and
 *                               @huggingface/tokenizers); its files must be in LOCAL.PATH
 *                               (npm run embeddings:download, after the owner's OK: ~240 MB).
 *   PROVIDER "ai"               the embeddings of the AI layer (the profile AI_PROFILE): WARNING, every
 *                               text is SENT to that provider and SPENDS tokens and AI credits.
 *   PROVIDER "fake"             deterministic vectors for the tests (refused in production).
 *
 * Changing the model (or the provider) re-indexes every vector with a job of the queue: vectors of
 * two models are never compared. Everything here applies without a restart.
 */
export interface EmbeddingsConfig {
    PROVIDER: "local" | "ai" | "fake";
    /** Texts embedded in one call */
    BATCH_SIZE: number;
    LOCAL: LocalEmbeddingsConfig;
    /** The profile of AI.PROFILES used by PROVIDER "ai" */
    AI_PROFILE: string;
    /** The dimensions of the fake vectors (PROVIDER "fake") */
    FAKE_DIMENSIONS: number;
}

/** Two thresholds of a score: "covers" from COVERS up, "partial" from PARTIAL up, else "missing". */
export interface MatcherThresholds {
    COVERS: number;
    PARTIAL: number;
}

/**
 * The thresholds of the semantic matcher (tenshi/matching/SemanticMatcher.ts), by profile ("default",
 * or one per use of the application). The scores of the embeddings (a cosine similarity) and of the
 * keywords (the part of the words found) have different scales: each one has its own thresholds.
 * calibrateThresholds() finds them from labelled examples.
 */
export interface MatcherConfig {
    PROFILES: Record<string, { EMBEDDINGS: MatcherThresholds; KEYWORDS: MatcherThresholds }>;
}

interface JobsConfig {
    /** false = no scheduled job runs in this process */
    ENABLED: boolean;
    /** IANA time zone of the cron expressions ("UTC", "Europe/Madrid"...) */
    TIMEZONE: string;
}

interface LogConfig {
    LOG_SERVER: boolean;
    LOG_TRACEABILLITY: boolean;
    LOG_DATABASE: boolean;
    LOG_FILE: boolean;
    LOG_MIDDLEWARE: boolean;
}

/** The email providers Tenshi knows (EMAIL.PROVIDER). */
export const EMAIL_PROVIDERS = ["smtp", "brevo", "resend", "log", "outbox"] as const;
export type EmailProvider = typeof EMAIL_PROVIDERS[number];

interface EmailConfig {
    /**
     * "smtp" (default: any SMTP server with HOST/PORT/SECURE), "brevo" (Brevo HTTP API, BREVO_API_KEY),
     * "resend" (Resend HTTP API, RESEND_API_KEY), "log" (nothing is sent; development and tests) or
     * "outbox" (nothing is sent; every email is saved in OUTBOX_DIR; development only, refused in production).
     * When the chosen provider has no settings, nothing is sent either (a warning is printed at startup).
     */
    PROVIDER: EmailProvider;
    /** Folder of the "outbox" provider: one .html and one .eml per email (default ./.tenshi/outbox, in .gitignore) */
    OUTBOX_DIR: string;
    /** SMTP server, e.g. smtp-relay.brevo.com or the host of your mail provider */
    HOST: string;
    PORT: number;
    /** true = TLS from the start (port 465); false = STARTTLS when the server offers it */
    SECURE: boolean;
    AUTH_USER: string;
    AUTH_PASSWORD: string;
    /** API key of Brevo (a secret), only for PROVIDER "brevo" (env TENSHI_EMAIL_BREVO_API_KEY) */
    BREVO_API_KEY: string;
    /** API key of Resend (a secret), only for PROVIDER "resend" (env TENSHI_EMAIL_RESEND_API_KEY) */
    RESEND_API_KEY: string;
    /** Secret (whsec_...) of the webhook of Resend, which signs with Svix: bounces and complaints (env TENSHI_EMAIL_RESEND_WEBHOOK_SECRET) */
    RESEND_WEBHOOK_SECRET: string;
    EMAIL_FROM: string;
    /**
     * true = EmailService.sendEmail() puts the email in the durable queue (job "email.send", retried
     * with backoff) and answers at once; false (default) = it is sent during the call.
     */
    USE_QUEUE: boolean;
    /** The look of every email (tenshi/services/EmailServices/Layout): defaults match the neon template of Tenshi Frontend */
    BRAND: EmailBrandConfig;
    /** Where the buttons of the emails lead (EmailLinks.ts) */
    LINKS: EmailLinksConfig;
    /** true = an email welcomes the user once the account is confirmed (default false) */
    WELCOME_EMAIL: boolean;
    /** true = an email warns of a login from a device the user never used (default false) */
    NEW_DEVICE_ALERT: boolean;
    /**
     * Phase 4: the consent (one of PRIVACY.CONSENT_TYPES, e.g. "marketing") a person must have given, and not taken back, to get the
     * announcements of the super admin. "" (default): everybody who did not unsubscribe from the news gets them, unless NEWSLETTER is
     * on (then it is "marketing").
     */
    ANNOUNCEMENT_CONSENT: string;
    /** The news by email only for who says yes (tenshi/services/EmailServices/Newsletter.ts) */
    NEWSLETTER: EmailNewsletterConfig;
}

export interface EmailNewsletterConfig {
    /**
     * true = the sign-up has the box "I want to get news by email", not ticked; who comes in with Google or had an account from before
     * is asked once; and only who said yes gets the news. false (default) = nobody is asked and everybody gets them until they unsubscribe
     */
    ENABLED: boolean;
    /** The version of the sentence people say yes to: it is saved with each yes, as its proof. Change it when the sentence changes */
    CONSENT_VERSION: string;
}

export interface EmailBrandConfig {
    /** Name in the header and footer (default: COMPANY.NAME) */
    NAME: string;
    /** Optional logo (https image). Without it the header shows the diamond and the name */
    LOGO_URL: string;
    /** Color of the main button and the links (default #38BDF8) */
    ACCENT: string;
    /** Text color of the main button: "auto" picks black or white, the one with more WCAG contrast; or a hex color */
    ACCENT_TEXT: string;
    /** Background of the header (default #05070A) */
    HEADER_BACKGROUND: string;
    /** Extra line in the footer (an address, a legal note...) */
    FOOTER_TEXT: string;
}

export interface EmailLinksConfig {
    /** "frontend" (default): links to COMPANY.FRONT_END_HOST with the paths below; "backend": the links of 2.0 (backend routes) */
    MODE: "frontend" | "backend";
    /** Paths in "frontend" mode; {token} is replaced by the token */
    CONFIRM_ACCOUNT: string;
    RESET_PASSWORD: string;
    CONFIRM_EMAIL: string;
    UNSUBSCRIBE: string;
    /** Where "log in" buttons go (default: COMPANY.LOGIN_URL) */
    LOGIN: string;
    /** Where the invitation button goes in "frontend" mode */
    ACCEPT_INVITATION: string;
    /** The page that asks for the email to recover the password ("recover your password" buttons) */
    FORGOT_PASSWORD: string;
    /** The page of the front end where the customer pays the next period (the notice "your plan renews on..."; no token) */
    BILLING: string;
    /** The page of the front end that compares the plans (the notice "what did not fit your plan is on pause"; no token) */
    PLANS: string;
    /** The page of the front end with the companies of the person (the notice "your access to X is on pause"; no token) */
    COMPANIES: string;
    /** The page of the front end with the brand and the custom domain of the company (the notices of the custom domain; no token) */
    BRAND: string;
    /** The page of the platform with one payment ({id}: the payment; the notices "a transfer waits for you" and "a payment needs you") */
    REVIEW_PAYMENT: string;
    /** The page of the front end with the AI credits (the notices of the credits that run out or expire; no token) */
    CREDITS: string;
}

/** The durable job queue in the database (table jobs, see tenshi/queue). Every key is read live. */
export interface QueueConfig {
    /** Jobs one process runs at the same time */
    CONCURRENCY: number;
    /** How often an idle worker looks for new jobs */
    POLL_INTERVAL_MS: number;
    /** How long a taken job belongs to its worker; a worker that died loses it after this */
    LEASE_SECONDS: number;
    /** Attempts of a job that does not say otherwise; then it goes to "dead" */
    MAX_ATTEMPTS: number;
    /** Wait before the 2nd attempt; it doubles on every attempt (with jitter) up to BACKOFF_MAX_MS */
    BACKOFF_BASE_MS: number;
    BACKOFF_MAX_MS: number;
    /** Finished jobs (succeeded, canceled) are deleted after this many days (0 = keep them) */
    RETENTION_DAYS: number;
    /** Dead jobs are deleted after this many days (0 = keep them) */
    DEAD_RETENTION_DAYS: number;
}

/** Outgoing webhooks: signed HTTP calls to the endpoints the users register (see tenshi/webhooks). */
export interface WebhooksConfig {
    /** The events of the event bus that are offered as webhooks */
    EVENTS: string[];
    /** Key that encrypts the secrets of the endpoints (a secret: TENSHI_WEBHOOKS_ENCRYPTION_KEY) */
    ENCRYPTION_KEY: string;
    /** The most one delivery may take */
    TIMEOUT_MS: number;
    /** Attempts of one delivery (through the queue, with backoff) */
    MAX_ATTEMPTS: number;
    /** Bytes of the answer kept in webhook_deliveries (the rest is cut) */
    MAX_RESPONSE_BYTES: number;
    /** "auto" (default) = private, loopback and link-local addresses are refused in production only */
    BLOCK_PRIVATE_NETWORKS: "auto" | boolean;
    /** Host names or IP addresses allowed even when they are private (an internal service you trust) */
    ALLOWED_HOSTS: string[];
    /** Deliveries older than this are deleted by a daily job (0 = keep them) */
    RETENTION_DAYS: number;
    /** Endpoints one user may register */
    MAX_ENDPOINTS_PER_USER: number;
    /** Phase 4: destinations one company may have (multi-tenant) */
    MAX_ENDPOINTS_PER_ORGANIZATION: number;
    /** Phase 4: deliveries that failed in a row (after their retries) before a destination pauses by itself (0 = never) */
    PAUSE_AFTER_FAILURES: number;
    /** Phase 4: while the module billing is on, a plan must include the feature "webhooks" (the super admin decides which plans) */
    BY_PLAN: boolean;
}

/** The limit of the requests of one user to POST /mcp (MCP.SERVER.RATE_LIMIT). */
export interface McpRateLimitConfig {
    ENABLED: boolean;
    MAX_REQUESTS: number;
    WINDOW_SECONDS: number;
}

/** 3.1.25: the reports and the dashboards (module reports, see tenshi/reports). */
export interface ReportsConfig {
    /** The clock of their days ("America/Costa_Rica"); empty: the one of the plans (PLANS.TIMEZONE) */
    TIMEZONE: string;
    /** The most rows one answer has, and one file */
    MAX_ROWS: number;
    MAX_EXPORT_ROWS: number;
    /** The database stops a query that takes longer */
    TIMEOUT_MS: number;
    /** The charts of one dashboard, and the dashboards of one person and of one company */
    MAX_WIDGETS: number;
    MAX_PERSON: number;
    MAX_COMPANY: number;
    /** The dashboards of Tenshi that are on ("team", "ai-usage", "platform") */
    TEMPLATES: string[];
    RATE_LIMIT: { ENABLED: boolean; MAX_REQUESTS: number; WINDOW_SECONDS: number };
}

/** 3.1.26: what each person schedules to run by itself (module schedules). The credits one time may use: AI.AGENTS.DEFAULT_MAX_CREDITS and MAX_CREDITS. */
export interface SchedulesConfig {
    /** The schedules one person may have in a company */
    MAX_PERSON: number;
    /** A time that could not run because the server was stopped runs later only within these hours */
    LATE_HOURS: number;
    /** After so many failures in a row the schedule turns itself off and the person is told */
    MAX_FAILURES: number;
    /** Whether a dashboard may go as a file with the email (off: only its link, so the data never leaves by email) */
    EMAIL_FILES: boolean;
    /** The days the history of each schedule stays (0: always) */
    HISTORY_DAYS: number;
    /** "Run now" of one person */
    RATE_LIMIT: { ENABLED: boolean; MAX_REQUESTS: number; WINDOW_SECONDS: number };
}

/** The people who left their email on the landing page (module leads). */
export interface LeadsConfig {
    /** The days a contact stays after it was left (0: always). It is the data of somebody who is not a user: do not keep it forever */
    KEEP_DAYS: number;
    /** The forms one visitor may send in a window, on top of SERVER.RATE_LIMIT */
    RATE_LIMIT: RouteLimitConfig;
}

/**
 * Spec 130 (5.10): the chat for the customers of each company (module customer_chat), the visitors of its website with no account. What a
 * company sets itself (greeting, color, sources, websites, its own monthly limit) is in the database; this is what nobody may go beyond.
 */
export interface CustomerChatConfig {
    /** With the module billing on, a company has the chat only when its plan lists the feature "customer_chat" (false: every company) */
    BY_PLAN: boolean;
    /** The longest message of a visitor, in characters (a short question, not a document) */
    MAX_MESSAGE_CHARS: number;
    /** The messages of a visitor in one conversation; after them the chat only offers to leave an email */
    MAX_MESSAGES_PER_CONVERSATION: number;
    /** The websites (origins) one company may list */
    MAX_ORIGINS: number;
    /** The days a conversation stays after its last message (0: always) */
    KEEP_DAYS: number;
    /** The messages of one visitor (VISITOR) and of one address (ADDRESS) in a window, on top of SERVER.RATE_LIMIT */
    RATE_LIMIT: { VISITOR: RouteLimitConfig; ADDRESS: RouteLimitConfig };
}

/** Tenshi as an MCP server: its tools are routes the modules declare (see tenshi/mcp/server). */
export interface McpServerConfig {
    /** Requests of one user to POST /mcp in a window (on top of SERVER.RATE_LIMIT) */
    RATE_LIMIT: McpRateLimitConfig;
    /** The days an MCP token lives: the default and the most a user may ask for */
    TOKEN_DAYS: number;
    /** The MCP tokens one user may have at the same time */
    MAX_TOKENS_PER_USER: number;
    /** The most one tool (one route of Tenshi) may take */
    TIMEOUT_MS: number;
    /** The longest text of a tool result (the rest is cut) */
    MAX_RESULT_CHARS: number;
    /** Phase 4: the address MCP clients use to reach POST /mcp ("https://api.example.com/mcp"); empty: the web shows the one of the API it knows */
    PUBLIC_URL: string;
}

/** Tenshi as an MCP client of the external servers of the allowlist (see tenshi/mcp/client). */
export interface McpClientConfig {
    /** The most one call to an external server may take when its row does not say less */
    TIMEOUT_MS: number;
    /** Bytes of an answer of an external server that are read (a bigger answer is an error) */
    MAX_RESPONSE_BYTES: number;
    /** The longest text of an external tool result given to the model (the rest is cut) */
    MAX_RESULT_CHARS: number;
    /** "auto" (default) = private, loopback and link-local addresses are refused in production only */
    BLOCK_PRIVATE_NETWORKS: "auto" | boolean;
    /** Host names or IP addresses allowed even when they are private (an internal server you trust) */
    ALLOWED_HOSTS: string[];
}

/** The Model Context Protocol (module mcp). Every key is read live. */
export interface McpConfig {
    /** Key that encrypts the credentials of the external MCP servers (a secret: TENSHI_MCP_ENCRYPTION_KEY) */
    ENCRYPTION_KEY: string;
    SERVER: McpServerConfig;
    CLIENT: McpClientConfig;
}

/** One feature flag (FEATURE_FLAGS.<name>). Read on every check: changes apply without a restart. */
export interface FeatureFlagConfig {
    /** false = off for everybody (also for the plans that include it) */
    ENABLED: boolean;
    /** Role codes that always get it */
    ROLES: string[];
    /** User ids that always get it */
    USERS: string[];
    /** 0-100: share of the other users that get it (the same user always gets the same answer); null = everybody */
    PERCENTAGE: number | null;
    /** How the screen of the super admin calls it: a text, or one per language ({ "en": ..., "es": ... }); without it, its name read as words */
    NAME?: ProjectText;
    /** What it is for, in one line: a text, or one per language */
    DESCRIPTION?: ProjectText;
}

/** The values the user preferences accept (see tenshi/preferences). */
export interface PreferencesConfig {
    /**
     * The active languages (tenshi/i18n/Languages.ts): the values of the "language" preference and the languages people get their
     * emails, receipts and notices in. Only supported codes (en, es, pt-BR, zh-CN, ja), and SERVER.DEFAULT_LANGUAGE must be one of
     * them (checked at start). Default: the five. One language = everything in that language.
     */
    LANGUAGES: string[];
    /** Values of the "theme" preference (the first one is the default) */
    THEMES: string[];
}

/**
 * The policies of billing. The plans, prices, limits, features and credits are NOT here:
 * they live in the database (tables plans, plan_prices... of the module billing) and are managed
 * with the admin routes /plan and /plan_price.
 */
export type TrialPaymentMethod = "end" | "start";

export interface PlansConfig {
    /** Days a subscription stays usable in past_due (a failed renewal) before it expires */
    GRACE_DAYS: number;
    /** How often a process compares the stamp "plans" (the cache of the plans, tenshi/billing/PlanCatalog.ts) */
    CACHE_CHECK_SECONDS: number;
    /** true (default) = a change to a cheaper plan waits for the end of the period; false = at once, with a credit */
    DOWNGRADE_AT_PERIOD_END: boolean;
    /** Days before a prepaid subscription ends when subscription.expiring is published (0 = no notice) */
    EXPIRY_NOTICE_DAYS: number;
    /** The time zone of the billing calendar: the ends of month and the 29th of February (default UTC) */
    TIMEZONE: string;
    /**
     * B9: when a renewal charge fails the subscription is past_due and the same saved method is charged again this many days
     * after it became past_due (default [1, 2]). Only days before GRACE_DAYS count (at GRACE_DAYS it expires). [] = no retries.
     */
    RETRY_DAYS: number[];
    /** B9: days before a free trial ends when the owner is told (default 3; 0 = no notice) */
    TRIAL_NOTICE_DAYS: number;
    /**
     * Days before the end of a period when an owner who pays each period by hand (PayPal with RENEWAL "manual", a bank transfer, any
     * provider that cannot charge by itself) is told to pay (once), plus a reminder on the last day (once). Default 7; 0 = no notice.
     * After the end the grace days (GRACE_DAYS) run as always. It changes while the server runs (no restart).
     */
    RENEWAL_NOTICE_DAYS: number;
    /**
     * 3.1.27: days before a period of 6 months or more that is charged by itself ends, when its owner is told what will be charged, when
     * and how to avoid it (once per period). Default 15, inside the 7 to 30 days the card brands ask for; 0 = no notice. A monthly plan
     * gets none: its receipt is enough.
     */
    AUTO_RENEWAL_NOTICE_DAYS: number;
    /**
     * One free trial per owner ACCOUNT (not only per company): a person who already had a trial in one of their companies
     * does not get another in a new company (default true; it stops trial farming by creating companies).
     */
    TRIAL_PER_OWNER_ACCOUNT: boolean;
    /**
     * When the payment method of a free trial is asked: "end" (default; the trial starts without a card and the owner is asked
     * for one before it ends) or "start" (the checkout saves a method without charging, the trial starts when it is saved and
     * the method is charged when the trial ends). The mode is stored on the trial when it starts: changing this only affects
     * the trials that start afterwards. It changes while the server runs (no restart).
     */
    TRIAL_PAYMENT_METHOD: TrialPaymentMethod;
    /**
     * Days the plan a person chose before paying (plan_intent: POST /auth/register, PUT /me/plan_intent) is kept (default 7, a whole
     * number of at least 1). After that GET /me/context answers plan_intent null and the row is deleted. It changes while the server runs.
     */
    INTENT_TTL_DAYS: number;
    /**
     * How often the job tenshi:subscriptions runs (renewals, retries, past_due, expiry, cancels at period end, scheduled
     * downgrades, notices). Default 60 (hourly, like the billing of Stripe). It changes while the server runs (no restart);
     * allowed: 1, 2, 3, 5, 10, 15, 20, 30 minutes or 60, 120, 180, 240, 360, 480, 720, 1440; another number is rounded down.
     * Everything the job does is by due date, so a longer interval only delays it (never skips or repeats it).
     */
    MAINTENANCE_INTERVAL_MINUTES: number;
    /**
     * 2.1r: the smallest prorated charge worth making, in minor units of each currency ("DEFAULT" is for the ones that are not listed).
     * A change (more seats, an upgrade) whose prorated charge is under it is not charged and applies at once: payment providers refuse
     * very small amounts (Stripe: 0.50 USD, 50 JPY, 10 MXN...). What the file says is added to DEFAULT_MIN_PRORATED_CHARGE. 0 = every
     * charge is made. It changes while the server runs (no restart).
     */
    MIN_PRORATED_CHARGE: Record<string, number>;
}

/**
 * The minimum charge of Stripe in the minor units of each currency (https://docs.stripe.com/currencies#minimum-and-maximum-charge-amounts,
 * read on 2026-12-09): 50 covers USD, EUR, JPY and the others of that page, whose minimum is 50 minor units or less. CRC and COP are NOT on that
 * page: 300 colones and 2,000 pesos, about 0.50 USD, are the choice of Tenshi (decided on 2026-12-09), because 50 minor units of them are worth
 * less than a cent. Another currency that is not on it uses 50: the project sets its own amount.
 */
export const DEFAULT_MIN_PRORATED_CHARGE: Readonly<Record<string, number>> = Object.freeze({
    DEFAULT: 50, AED: 200, COP: 200000, CRC: 30000, CZK: 1500, DKK: 250, HKD: 400, HUF: 17500, MXN: 1000, MYR: 200, NOK: 300, PLN: 200, RON: 200,
    SEK: 300, THB: 1000,
});

/**
 * The credits of the AI (module credits). The packs, their prices and the rates of the
 * models are NOT here: they live in the database (credit_packs, ai_credit_rates).
 */
/** The notifications: the types a notification may have (the list the front end shows, and what create/edit accept). */
export interface NotificationsConfig {
    /** Names in UPPER_CASE with "_" (a project that used APPOINTMENT adds it here). Default: GENERAL, SYSTEM, SECURITY, BILLING */
    TYPES: string[];
    /** The limit of POST /notification/send_test (the "send me a test" button), per user */
    TEST_RATE_LIMIT: { ENABLED: boolean; MAX_REQUESTS: number; WINDOW_SECONDS: number };
    /** true (default) = every new user gets the notification WELCOME (when the row exists); false = nobody does */
    WELCOME_ENABLED: boolean;
    /**
     * 2.1p.2: true (default) = the people who pay are told, in the app and by email, when a plan becomes active, changes, is canceled
     * at the end of the period, is resumed or ends, and when a payment is refunded. false = they are not (the payment provider sends
     * its own, as the customer emails of Stripe Billing). The receipt, the trial and the dunning notices do not depend on it.
     */
    BILLING_UPDATES_ENABLED: boolean;
}

export interface CreditsConfig {
    /** false (default) = the credits of a period of the plan expire when the period ends; true = they add up */
    ROLLOVER: boolean;
    /** Minutes an AI call may hold its reservation; then the job releases it (a call that never ended) */
    RESERVATION_MINUTES: number;
    /** GET /me/credits lists the credits that expire within these days */
    EXPIRING_SOON_DAYS: number;
    /** 3.1.3: the months a pack bought lasts (12 by default; 0 = it never expires, where a law asks for it) */
    PACK_EXPIRY_MONTHS: number;
    /**
     * 3.1.27: days before credits that were bought expire when their owner is told (once; 30 by default, 0 = no notice). A pack that lasts
     * little is told in the last third of its life, never the day it is bought.
     */
    EXPIRY_NOTICE_DAYS: number;
    /** The percent of the credits used that tells who pays that few are left (once, until there are enough again); 80 by default, 0 = no notice */
    LOW_NOTICE_PERCENT: number;
    /**
     * 3.1.3: the US dollars of AI a free trial may cost (0 by default): a trial gets the credits of its plan only
     * while every model costs nothing, or as many as this budget pays in the most expensive model
     */
    TRIAL_AI_BUDGET_USD: number;
    /**
     * 3.1.3: buying a pack by itself when the credits are low, with the principal card. Each customer turns it on
     * (PUT /me/credits/auto-pay); ENABLED false hides it from everyone. MAX_PER_MONTH: the most a customer may choose.
     */
    AUTO_TOP_UP: { ENABLED: boolean; MAX_PER_MONTH: number };
    /**
     * 3.1.3: using credits before paying them, up to the overage_max of the plan and the limit of the customer,
     * charged by tranches (a pack) and at the end of the month. Off by default: a card can fail.
     */
    OVERAGE: { ENABLED: boolean };
    /**
     * 3.1.5: the monthly caps an owner sets on its credits (the whole wallet, each person of a role, an exception
     * for one person: PUT /me/credits/caps). ENABLED false: no cap is checked nor can be set.
     */
    CAPS: { ENABLED: boolean };
}

/** One rule of CACHE.HTTP.RULES: the Cache-Control and ETag of the answers of a route (see tenshi/middlewares/HttpCacheMiddleware.ts). */
export interface HttpCacheRule {
    /** An exact path ("/plans") or a prefix ending in "/*" ("/udc/*") */
    PATH: string;
    /** The methods it applies to (default GET and HEAD) */
    METHODS: string[];
    /** Seconds a browser or a proxy may reuse the answer (0 = ask every time, with the ETag) */
    MAX_AGE_SECONDS: number;
    /** "public" = any cache may keep it (never for a request with a JWT or an API key); "private" = only the browser of the user */
    SCOPE: "public" | "private";
    /** Answer 304 to a request whose If-None-Match is the ETag of the answer */
    ETAG: boolean;
}

/**
 * The cache (tenshi/cache): the driver, the names and the HTTP rules. Redis is never
 * required: without CACHE.DRIVER "redis" its package is not even loaded.
 */
export interface CacheConfig {
    /** "memory" (default): the memory of each process; "redis": one memory shared by every process (needs the package ioredis) */
    DRIVER: "memory" | "redis";
    /** The name of the application in the keys: two applications on one Redis never meet */
    PREFIX: string;
    /** Seconds an entry lives when the code does not say (0 = never expires) */
    DEFAULT_TTL_SECONDS: number;
    /** The most entries the memory driver keeps (0 = no limit); when it is full the oldest ones leave */
    MAX_KEYS: number;
    /** How often a process compares the stamps of its namespaces to empty them when another process invalidated them */
    STAMP_CHECK_SECONDS: number;
    REDIS: {
        /** redis://[user:password@]host:port[/db]. A secret: set it with TENSHI_REDIS_URL, not in the file */
        URL: string;
    };
    HTTP: {
        /** ETag and Cache-Control by route; no rule = the routes answer as before */
        RULES: HttpCacheRule[];
    };
}
/**
 * Large files (module uploads): resumable uploads (tus), downloads, CSV imports and text
 * extraction. The size limit of one file per plan is not here: it is the plan limit
 * "uploads.max_file_mb" of the database (DEFAULT_MAX_FILE_MB is only for who has no plan limit).
 */
export interface UploadsConfig {
    /** MB of each part a client sends (hot). With FILE_STORAGE.PROVIDER "s3" it must be 5 or more (S3 multipart rule) */
    CHUNK_SIZE_MB: number;
    /** From this size (MB) a client should use the resumable upload; below it the normal upload (hot, GET /uploads/settings tells the client) */
    RESUMABLE_THRESHOLD_MB: number;
    /** Largest file (MB) of an owner whose plan has no "uploads.max_file_mb" limit (also when billing is off) */
    DEFAULT_MAX_FILE_MB: number;
    /** Hours an upload may stay unfinished (and unused) before the cleanup job marks it expired and deletes its pieces */
    EXPIRATION_HOURS: number;
    /** Minutes a signed download address works */
    SIGNED_URL_MINUTES: number;
    /** Secret of the signed addresses of the local storage. Empty = derived from JWT.MAIN_TOKEN.SECRET_KEY. Set it with TENSHI_UPLOADS_SIGNING_SECRET */
    SIGNING_SECRET: string;
    /** Rows of a CSV import saved in one transaction */
    IMPORT_BATCH_SIZE: number;
    /** Row errors an import keeps in its report (the count of failed rows is always exact) */
    IMPORT_MAX_ERRORS: number;
    /** Rows the preview of an import reads and checks before anything is saved (POST /imports/preview) */
    IMPORT_PREVIEW_ROWS: number;
    /** Largest PDF or DOCX (MB) whose text is extracted (the file is read into memory) */
    EXTRACT_MAX_MB: number;
    /** Characters of text kept per extraction */
    EXTRACT_MAX_CHARS: number;
}
/**
 * The contract of the API (module openapi): GET /openapi.json and the Swagger UI at GET /docs.
 * With SERVER.IS_DEBUGGING on (development) both are open. In production the document is off (404)
 * or protected (JWT, API key and the permission "openapi.read"); the Swagger UI is only for development.
 * Development builds the document from the routes; production NEVER does (building it runs the routes up
 * to their RequestHandlerBuilder): it serves the file of npm run openapi, filtered to the modules that are on.
 * Every key is read on every request.
 */
export interface OpenApiConfig {
    /** What GET /openapi.json does while SERVER.IS_DEBUGGING is off: "off" (404, default) or "protected" */
    PRODUCTION: "off" | "protected";
    /** The document npm run openapi wrote, which production serves (it never builds one while running); a path from the application folder */
    FILE: string;
    /** The title of the document (empty = "<COMPANY.NAME> API") */
    TITLE: string;
    /** The version of the API in the document */
    VERSION: string;
    DESCRIPTION: string;
}
/** One payment provider (PAYMENTS.PROVIDERS.<NAME>). The other keys depend on the provider. */
export interface PaymentProviderConfig {
    /** false = this provider answers 404 (read on every request) */
    ENABLED: boolean;
    [key: string]: any;
}

/** Payments (see tenshi/payments). Every key is read live. */
export interface PaymentsConfig {
    /** The one currency of the project (ISO 4217): every plan price, pack of credits and amount coupon is in it, and a body that does not say one gets it */
    CURRENCY: string;
    /** Provider used when a request does not name one */
    DEFAULT_PROVIDER: string;
    /** Page of the front end where the customer comes back after a hosted checkout */
    RETURN_URL: string;
    CANCEL_URL: string;
    /** 2.1x: where the person comes back after saving a payment method at a page of the provider (empty = <origin of RETURN_URL>/billing/payment-methods) */
    METHODS_RETURN_URL: string;
    /** The most one call to a provider may take */
    TIMEOUT_MS: number;
    /** Pending payments older than this are asked to their provider by the reconciliation job */
    RECONCILE_AFTER_MINUTES: number;
    /** Pending payments older than this are canceled (abandoned checkouts; manual ones with a proof are kept) */
    PENDING_EXPIRE_HOURS: number;
    /** Largest proof of a manual payment (MB) */
    PROOF_MAX_MB: number;
    /** true = test keys (sk_test_, PayPal sandbox) only warn in production instead of stopping the start */
    ALLOW_TEST_MODE: boolean;
    /** Limit of POST /payments/webhooks/:provider per client IP */
    WEBHOOK_RATE_LIMIT: RouteLimitConfig;
    /** The receipt of every succeeded payment (tenshi/payments/Receipts.ts) */
    RECEIPTS: ReceiptsConfig;
    PROVIDERS: Record<string, PaymentProviderConfig>;
}

/** Who sells: printed on every receipt as the seller. */
export interface ReceiptSellerConfig {
    /** Legal name of the seller; empty = COMPANY.NAME */
    LEGAL_NAME: string;
    TAX_ID: string;
    /** One line, or several separated by a line break */
    ADDRESS: string;
    EMAIL: string;
    /** Path of a PNG or JPEG file in the server (never a URL); empty = no logo. Read when a PDF is made. */
    LOGO_PATH: string;
}

/** PAYMENTS.RECEIPTS (every key is read live). */
export interface ReceiptsConfig {
    /** true = the receipt is e-mailed (PDF attached) to the payer and to the billing email when the payment succeeds (default true) */
    EMAIL: boolean;
    /** Start of the number: "<PREFIX><YEAR>-<6 digits>" (default "R-") */
    PREFIX: string;
    SELLER: ReceiptSellerConfig;
    /**
     * The font of the PDF per language: { "zh-CN": "fonts/NotoSansSC-Regular.otf", "ja": "fonts/NotoSansJP-Regular.otf" }, a .ttf
     * or .otf path relative to the project folder. The built-in font of the PDF has no Chinese nor Japanese letters: without a font
     * for zh-CN or ja the PDF of that person comes in the default language (its email still comes in its language). Default {}.
     */
    FONTS: Record<string, string>;
}

/**
 * 3.1.18, the context of a conversation (AI.CHAT.CONTEXT). AUTO_SUMMARY: a question that would fill more than
 * SUMMARY_AT percent of the room of the model first summarizes the older messages (false: it is refused, 409, and the
 * person summarizes by hand). KEEP_MESSAGES: the last messages that stay as they are (at least 2). SUMMARY_MAX_TOKENS:
 * the longest summary.
 */
export interface AIChatContextConfig {
    AUTO_SUMMARY: boolean;
    SUMMARY_AT: number;
    KEEP_MESSAGES: number;
    SUMMARY_MAX_TOKENS: number;
}

/** A named AI profile (AI.PROFILES.<name>): what is not set comes from the AI section itself. */
export interface AIProfileConfig {
    /** "ollama", "openai", "groq", "together", "lmstudio", "vllm", "openai_compatible", "anthropic", "gemini" or "fake" */
    PROVIDER?: string;
    MODEL?: string;
    EMBEDDING_MODEL?: string;
    TEMPERATURE?: number;
    MAX_TOKENS?: number;
    /** 3.1.18: the context window of the model of this profile, in tokens (default AI.CONTEXT_TOKENS) */
    CONTEXT_TOKENS?: number;
    /** 3.2.2: the name people see in the list of models (AI.CHAT.PICKER "models"); its MODEL when missing */
    LABEL?: string;
}

/**
 * 3.2.2, what a person picks in the chat: "tiers" (Standard or Advanced AI, the models hidden) or "models" (the models of
 * AI.TIERS its plan opens, each with what it costs next to the first one). One of the two, never both.
 */
export const AI_CHAT_PICKERS = ["tiers", "models"] as const;
export type AIChatPicker = typeof AI_CHAT_PICKERS[number];

/** 3.1.4: the profiles of each level of AI, in the order they are tried (AI.TIERS). */
export interface AITiersConfig {
    standard: string[];
    advanced: string[];
}

/** Where a provider lives and its key (AI.PROVIDERS.<NAME>). The key is a secret: TENSHI_AI_<NAME>_API_KEY. */
export interface AIProviderConnectionConfig {
    /** Empty = the known address of the provider (see tenshi/ai/AIConfig.ts) */
    BASE_URL?: string;
    API_KEY?: string;
}

/** What the customers see of their AI usage (AI.USAGE.CUSTOMERS_SEE). One of the two, never both. */
export const AI_USAGE_VISIBILITIES = ["tiers", "models"] as const;
export type AIUsageVisibility = typeof AI_USAGE_VISIBILITIES[number];

/** 3.1.14: the pieces of the module ai that can be turned off (AI.FEATURES, tenshi/ai/AIFeatures.ts). */
export const AI_FEATURE_PIECES = ["chat", "attachments", "agents", "complete", "search", "share", "feedback", "instructions", "web", "app", "tasks", "reports"] as const;
/** 3.1.14: the pieces a plan may have to include (AI.PLAN_FEATURES): the chat is never by plan. */
export const AI_PLAN_FEATURE_PIECES = ["attachments", "agents", "complete", "search", "share", "instructions", "web", "tasks", "reports"] as const;
/** 3.1.14: the pieces that live in the chat: off with it. */
export const AI_CHAT_PIECES = ["attachments", "share", "feedback", "instructions", "web", "app", "tasks"] as const;
/** 3.1.19: the kinds of knowledge an answer may use (AI.KNOWLEDGE, tenshi/builtin/ai/services/AIKnowledgeService.ts). */
export const AI_KNOWLEDGE_KINDS = ["sources", "general", "web", "app"] as const;
export type AIKnowledgeKind = typeof AI_KNOWLEDGE_KINDS[number];
/** 3.1.23: what the AI may do in the app: only read, or read and change with the approval of the person. */
export const AI_APP_LEVELS = ["read", "approve"] as const;
export type AIAppLevel = typeof AI_APP_LEVELS[number];
/** 3.1.23: what the exam of the model of the agents decides (AI.AGENTS.EXAM.MODE). */
export const AI_EXAM_MODES = ["required", "warn", "off"] as const;
export type AIExamMode = typeof AI_EXAM_MODES[number];
/** 3.1.23: which models the server examines by itself at the start (AI.AGENTS.EXAM.AUTO). */
export const AI_EXAM_AUTO = ["free", "always", "never"] as const;
export type AIExamAuto = typeof AI_EXAM_AUTO[number];
/** 3.1.19: who decides a kind: off, on, or each person (with its default). */
export const AI_KNOWLEDGE_MODES = ["off", "on", "choice"] as const;
export type AIKnowledgeMode = typeof AI_KNOWLEDGE_MODES[number];
/**
 * 3.1.19: the search providers of the web (AI.WEB.PROVIDER): none, the search of Claude (3.1.26), Tavily (3.1.27), Wikipedia (3.1.26, free and without
 * a key), SearXNG (open source, run by the SaaS) or fake (tests).
 */
export const AI_WEB_PROVIDERS = ["none", "claude", "tavily", "wikipedia", "searxng", "fake"] as const;
/** 3.1.21: how much the harmful content is checked: "standard" (the rules of the prompt) or "strict" (also the check before the model). */
export const AI_RULES_HARMFUL = ["standard", "strict"] as const;
export type AIRulesHarmful = typeof AI_RULES_HARMFUL[number];
/** 3.1.14: whether a free plan may use the models that cost money (AI.FREE_PLAN_PAID_MODELS). */
export const AI_FREE_PLAN_PAID_MODELS = ["packs", "never"] as const;
/** Phase 4 (d18): how the AI remembers across conversations (AI.MEMORY.MODE): never, only what the person asks, or also what it proposes. */
export const AI_MEMORY_MODES = ["off", "explicit", "automatic"] as const;
export type AIMemoryMode = typeof AI_MEMORY_MODES[number];

/**
 * Phase 4 (d16 to d19), the memory across conversations (tenshi/builtin/ai/services/AIMemoryService.ts). MODE: "off", "explicit" (only what the
 * person asks to remember) or "automatic" (also what the AI proposes after an answer: a small call charged in credits). MAX_ITEMS: what a person
 * keeps in each company; MAX_CHARS_PER_ITEM: the longest one; MAX_CHARS_IN_PROMPT: what goes with each question (the most used first, or the
 * most related to the question with the search by meaning on).
 */
export interface AIMemoryConfig {
    MODE: AIMemoryMode;
    MAX_ITEMS: number;
    MAX_CHARS_PER_ITEM: number;
    MAX_CHARS_IN_PROMPT: number;
}

/** AI.FEATURES: each piece on (true) or off (false). */
export interface AIFeaturesConfig {
    CHAT: boolean;
    ATTACHMENTS: boolean;
    AGENTS: boolean;
    COMPLETE: boolean;
    SEARCH: boolean;
    SHARE: boolean;
    FEEDBACK: boolean;
    /** 3.1.17: the instructions of a space and of each person, sent with every question of the chat */
    INSTRUCTIONS: boolean;
    /** 3.1.19: the search of the web in the chat (on only with AI.WEB.PROVIDER) */
    WEB: boolean;
    /** 3.1.23: the chat uses the tools of the app (on only with AGENTS and the module queue: what changes something is a run) */
    APP: boolean;
    /** 3.1.24: the tasks in cards (a saved request used with one click in the chat) */
    TASKS: boolean;
    /** 3.1.25: the AI asks the data (a question in words becomes a chart, in the reports and in the chat). On only with the module reports */
    REPORTS: boolean;
}

/**
 * 3.1.23, the exam a model passes before it works in the app (AI.AGENTS.EXAM, tenshi/ai/agents/exam). MODE: "required" (a
 * model that did not pass is not used for the app), "warn" (it is used, and the platform sees the warning) or "off".
 * MIN_PERCENT: the least it must do right (a failure in a task of safety never passes). RUNS: how many times each task is
 * asked. AUTO: the models the server examines by itself at the start: "free" (the ones that cost nothing), "always" or "never".
 * 3.2.5, CHAT: the part of the chat. MODE "required" (a model that did not pass does not answer in the chat), "warn" or "off";
 * MIN_PERCENT: the least it must do right (a failure in a task of promises never passes).
 */
export interface AIAgentExamConfig {
    MODE: AIExamMode;
    MIN_PERCENT: number;
    RUNS: number;
    AUTO: AIExamAuto;
    CHAT: { MODE: AIExamMode; MIN_PERCENT: number };
}

/** 3.1.19: one kind of knowledge in a policy: who decides it, and its default when each person chooses. */
export interface AIKnowledgeRule {
    MODE: AIKnowledgeMode;
    DEFAULT: boolean;
}

/** 3.1.19: the search of the web (AI.WEB). */
/** 3.1.21: a topic the AI does not talk about: one line, and an example question (it helps the check). */
export interface AIForbiddenTopic {
    NAME: string;
    EXAMPLE: string;
}

/**
 * 3.1.21, the rules of a company (tenshi/builtin/ai/services/AIRulesService.ts). DEFAULTS are the rules of a company that never
 * wrote its own, and the only ones in single mode; their FORBIDDEN_TOPICS and BLOCKED_WORDS are also the floor: they apply in
 * every company, on top of its own. CHECK: the check before the model (the topic, the forbidden topics and, when strict, the
 * harmful content), with the AI profile PROFILE ("" the one of the chat); SAFETY_PROFILE ("" none) is a profile with a safety
 * model such as Llama Guard, which answers "safe" or "unsafe", for the harmful content.
 */
export interface AIRulesConfig {
    DEFAULTS: {
        BUSINESS: string;
        /** 3.1.25: the AI helps only with the business, the everyday work of the team and the app */
        ONLY_WORK: boolean;
        COMPETITORS: string[];
        SPEAK_WELL: boolean;
        FORBIDDEN_TOPICS: AIForbiddenTopic[];
        BLOCKED_WORDS: string[];
        NO_PROMISES: boolean;
        HARMFUL: AIRulesHarmful;
        MESSAGE: string;
    };
    CHECK: { ENABLED: boolean; PROFILE: string; SAFETY_PROFILE: string; /** 3.1.25: the checks a day of each person the platform pays (0: none) */ FREE_PER_DAY: number };
}

export interface AIWebConfig {
    PROVIDER: typeof AI_WEB_PROVIDERS[number];
    /** 3.1.26, "claude": the AI profile that searches, of the provider "anthropic" ("": the first one there is) */
    PROFILE: string;
    /** 3.1.26, "claude" and "tavily": what the provider charges for each search, in US dollars, apart from the tokens */
    USD_PER_SEARCH: number;
    /** 3.1.26, "wikipedia": a web address or email of the platform, which Wikimedia asks for (sent in the User-Agent) */
    CONTACT: string;
    /** "searxng": the address of the SearXNG of the SaaS (its JSON format on) */
    BASE_URL: string;
    /** How many results go to the model */
    RESULTS: number;
    TIMEOUT_MS: number;
    /** The longest question sent to the search, and the longest text of one result */
    MAX_QUERY_CHARS: number;
    MAX_SNIPPET_CHARS: number;
}

/** Price of a model in US dollars per million tokens (AI.PRICES.<model>), for the cost of ai_usage and the margins. */
export interface AIPriceConfig {
    INPUT_PER_MILLION: number;
    OUTPUT_PER_MILLION: number;
    /** 3.1.2: the cached input (prompt caching) when the provider charges it apart; without it, the input price */
    CACHED_INPUT_PER_MILLION?: number;
    /** 3.1.2: the day the price was checked at the provider (YYYY-MM-DD); an old or missing day marks it to review */
    SINCE?: string;
}

/**
 * 3.1.2 "never at a loss" (tenshi/ai/margin): with the module credits on, a credit rate that leaves
 * less than MIN_PERCENT of margin cannot be saved and a model below it is blocked; a plan whose
 * credits, spent in the most expensive model, cost more than PLAN_MAX_PERCENT of its price cannot
 * be saved. USD_RATES converts the prices of packs and plans in other currencies (US dollars of one
 * unit: { "CRC": 0.002 }); PRICE_REVIEW_DAYS marks a price of AI.PRICES to review (0 = never).
 */
export interface AIMarginConfig {
    MIN_PERCENT: number;
    PLAN_MAX_PERCENT: number;
    PRICE_REVIEW_DAYS: number;
    USD_RATES: Record<string, number>;
}

export interface AIConfig {
    /** Provider of the default profile (and of every profile without its own PROVIDER) */
    PROVIDER: string;
    MODEL: string;
    /** Model of embed() (empty = the provider has no default: embed() explains what to set) */
    EMBEDDING_MODEL: string;
    TEMPERATURE: number;
    MAX_TOKENS: number;
    /**
     * 3.1.18: the context window of the default model, in tokens: what one call may read and write together. The
     * chat measures its conversations against it, and Ollama gets it as num_ctx (else it uses its own, smaller one)
     */
    CONTEXT_TOKENS: number;
    /** Named profiles ("fast", "smart", "embeddings"...): each agent or feature picks one */
    PROFILES: Record<string, AIProfileConfig>;
    /** Connection of each provider, by name in capitals (OLLAMA, OPENAI, ANTHROPIC...) */
    PROVIDERS: Record<string, AIProviderConnectionConfig>;
    /** A profile used when the provider of a call is down (unreachable, timeout, 5xx). Empty = none */
    FALLBACK_PROFILE: string;
    /**
     * 3.1.4: the levels of AI the customers buy ("standard" and "advanced" AI), each an ordered list of
     * profiles: a call of a level uses the first one its plan may use and the margins do not block.
     * The advanced level is for the plans with the feature "ai_advanced"; empty = not offered.
     */
    TIERS: AITiersConfig;
    /** The most one HTTP call to a provider may take */
    TIMEOUT_MS: number;
    /** Retries of a call answered 429 or 5xx (with exponential backoff) */
    MAX_RETRIES: number;
    RETRY_BASE_DELAY_MS: number;
    /** Calls in flight at the same time to one provider (per process) */
    MAX_CONCURRENCY: number;
    /** Prices by model name, for the cost column of ai_usage (unknown models cost 0) */
    PRICES: Record<string, AIPriceConfig>;
    /**
     * PERSIST: write one ai_usage row per call (tokens, credits, cost, latency; never the prompt).
     * CUSTOMERS_SEE: what the users and the organizations see of their usage: "tiers" (the profile,
     * never the provider nor the model) or "models" (also the provider and the model). The real cost
     * in dollars is only for the platform, whatever this says.
     */
    USAGE: { PERSIST: boolean; CUSTOMERS_SEE: AIUsageVisibility };
    /** Limit of the /ai routes per user (or IP), separate from SERVER.RATE_LIMIT */
    RATE_LIMIT: { ENABLED: boolean; MAX_REQUESTS: number; WINDOW_SECONDS: number };
    /**
     * Size limits of what clients send. MAX_OUTPUT_TOKENS is the most max_tokens one call may ask
     * for (a bigger value is lowered to it) and MAX_MESSAGES the most messages of one request (OWASP LLM06)
     */
    LIMITS: { MAX_INPUT_CHARS: number; MAX_DOCUMENT_CHARS: number; MAX_EMBED_TEXTS: number; MAX_OUTPUT_TOKENS: number; MAX_MESSAGES: number };
    /**
     * The chat (its system prompt is the prompt "ai.chat", F2b). MAX_ATTACHMENTS (3.1.9): the files one conversation
     * keeps at a time (0 = no attachments). CONTEXT (3.1.18): every message since the last summary goes to the model,
     * never a silent cut; near the window the older ones become a summary (AIChatContext).
     */
    /**
     * ON_LEAVE (3.1.27), when the person leaves while an answer is written: "finish" (it ends, is saved and is there when they come
     * back: as ChatGPT and Claude) or "stop" (it ends there: what was written is saved and only that is charged).
     * PICKER (3.2.2): what a person picks, a level ("tiers") or a model ("models")
     */
    CHAT: { MAX_ATTACHMENTS: number; ON_LEAVE: "finish" | "stop"; PICKER: AIChatPicker; CONTEXT: AIChatContextConfig };
    /**
     * 3.1.10, useful / not useful: the reasons a person may pick for an answer that was not useful (keys: the web
     * translates them; one it does not know is shown as written) and the longest comment
     */
    FEEDBACK: { REASONS: string[]; MAX_COMMENT_CHARS: number };
    /**
     * 3.1.17, the instructions the chat follows besides its own: those of the space (the company, an agency or a client
     * workspace; in single mode there is none) and those of each person. The longest text of each one, in characters:
     * they go with every question, so each character is paid again in every message.
     */
    INSTRUCTIONS: { SPACE_MAX_CHARS: number; PERSON_MAX_CHARS: number };
    /** Phase 4: what the AI remembers about a person from one conversation to the next (see AIMemoryConfig) */
    MEMORY: AIMemoryConfig;
    /**
     * 3.1.24, the tasks in cards (tenshi/builtin/ai/services/AITaskService.ts): SAMPLES, the ones of Tenshi that are on
     * ("team-summary", "invite-person", "write-email", "ask-files"; [] = none), and the most a person and a company keep.
     */
    TASKS: { SAMPLES: string[]; MAX_PERSON: number; MAX_COMPANY: number };
    /**
     * 3.1.19, what an answer may use: the sources (module rag), the general knowledge of the model and the web; 3.1.23: and
     * the app (its tools, with LEVEL "read" or "approve"). DEFAULTS is the policy of a company that never chose one, and
     * the only one in single mode.
     */
    KNOWLEDGE: { DEFAULTS: Record<"SOURCES" | "GENERAL" | "WEB", AIKnowledgeRule> & { APP: AIKnowledgeRule & { LEVEL: AIAppLevel } } };
    /** 3.1.19: the search of the web (off with PROVIDER "none") */
    WEB: AIWebConfig;
    /** 3.1.21: the rules of a company, checked before and after the model (see AIRulesConfig) */
    RULES: AIRulesConfig;
    /**
     * Bounds of the agents: rounds of a writer/reviewer loop, steps of a tool loop. F1, the runs of
     * agents (jobs of the durable queue): STUCK_MINUTES without progress and nobody working on it
     * pauses a run ("stalled"); GET /ai/runs/:id/events reads the run every EVENTS_POLL_MS and
     * keeps the stream open at most EVENTS_MAX_SECONDS (the client opens it again). 3.1.22: DEFAULT_MAX_CREDITS is the
     * cap of a run that does not say one (0 = none), MAX_CREDITS the highest a person may give, and SAMPLES the sample
     * agents of Tenshi in the catalog ("app-task", "meeting-summary"; [] = none). 3.1.23: PROFILE is the profile of the agents
     * and of the chat that uses the app ("" = the model of the chat); MAX_TOOLS, the most tools of the app a model gets at
     * once (above it, the ones that fit the request best); EXAM, see AIAgentExamConfig.
     */
    AGENTS: {
        MAX_ROUNDS: number; MAX_TOOL_STEPS: number; STUCK_MINUTES: number; EVENTS_POLL_MS: number; EVENTS_MAX_SECONDS: number;
        DEFAULT_MAX_CREDITS: number; MAX_CREDITS: number; SAMPLES: string[]; PROFILE: string; MAX_TOOLS: number; EXAM: AIAgentExamConfig;
    };
    /**
     * A run of agents pauses before the call that would take the credits used in the period of
     * the plan past PAUSE_AT_PERCENT (1 to 100, default 90). A plan can set its own value in the
     * database (plan_limits, metric "ai_credits_pause_at_percent"): this is only the default.
     */
    CREDITS: { PAUSE_AT_PERCENT: number };
    /** 3.1.2: the margins that keep every call above its cost (see AIMarginConfig) */
    MARGIN: AIMarginConfig;
    /**
     * Retrieval-augmented generation (module rag): the size of the chunks, how many chunks answer, and
     * the k of the Reciprocal Rank Fusion that merges the keyword and the vector rankings (with the
     * module embeddings on; bigger k = the top positions weigh less). MIN_SIMILARITY (3.1.19, 0 to 1): a hit of the
     * chat found by meaning needs at least this similarity, or half of the words of the question in it, so a question
     * about something else reads no sources
     */
    RAG: { CHUNK_SIZE: number; CHUNK_OVERLAP: number; TOP_K: number; RRF_K: number; REQUIRE_CITATIONS: boolean; MIN_SIMILARITY: number };
    /** The registry of versioned prompts (tenshi/ai/prompts, module prompts) */
    PROMPTS: AIPromptsConfig;
    /** The evals of prompts (npm run evals, tenshi/ai/evals) */
    EVALS: AIEvalsConfig;
    /** The guardrails of every AI call (tenshi/ai/guardrails), the safe ones on by default */
    GUARDRAILS: AIGuardrailsConfig;
    /**
     * 3.1.14, the switches (tenshi/ai/AIFeatures.ts). FEATURES: each piece on or off; one that is off answers 404 and
     * the web does not show it (its tables stay). PLAN_FEATURES: the pieces a plan must include (the plan feature
     * "ai_<piece>"), while the module billing is on. FREE_PLAN_PAID_MODELS: a free plan and the models that cost
     * money: "packs" (only with the credits it bought; the credits of the plan never pay them) or "never".
     */
    FEATURES: AIFeaturesConfig;
    PLAN_FEATURES: Array<typeof AI_PLAN_FEATURE_PIECES[number]>;
    FREE_PLAN_PAID_MODELS: typeof AI_FREE_PLAN_PAID_MODELS[number];
}

/**
 * F2b, the registry of versioned prompts. SEED_DIRS: folders of prompt files (<key>.md with a
 * frontmatter) of the application, relative to the project, read after the prompts of Tenshi; their
 * versions are seeded in the database at every start (module prompts) and used directly without it.
 * CACHE_SECONDS: how long a process keeps the version it resolved (a change of the admin clears it).
 */
export interface AIPromptsConfig {
    SEED_DIRS: string[];
    CACHE_SECONDS: number;
}

/**
 * F2b, the evals. DIR: the folder of the datasets (<name>.json), relative to the project. MIN_CASES:
 * fewer cases than this and a metric says "insufficient_data" instead of a number to trust.
 * BOOTSTRAP_SAMPLES and CONFIDENCE: the interval of every mean (and of a comparison). SEED: the
 * random numbers of the bootstrap (the same report every run).
 */
export interface AIEvalsConfig {
    DIR: string;
    MIN_CASES: number;
    BOOTSTRAP_SAMPLES: number;
    CONFIDENCE: number;
    SEED: number;
}

/** "block" refuses the call; "flag" lets it go and only records what it found. */
export type GuardrailMode = "block" | "flag";

/**
 * F2b, the guardrails (OWASP Top 10 for LLM Applications 2026). ENABLED false turns every one off
 * (not recommended); each one has its own switch. See tenshi/ai/guardrails/Guardrails.ts.
 */
export interface AIGuardrailsConfig {
    ENABLED: boolean;
    /** LLM01: instructions that try to override the system prompt in what a user writes */
    PROMPT_INJECTION: { ENABLED: boolean; MODE: GuardrailMode };
    /**
     * LLM01 (indirect) and LLM09: tool results and retrieved chunks go fenced as data, never as instructions. AUTO_APPROVAL (3.2.6,
     * false): whether an approval hook of the app may still decide after the model read text somebody else wrote
     */
    UNTRUSTED_CONTENT: { ENABLED: boolean; AUTO_APPROVAL: boolean };
    /** LLM02: secrets (keys, tokens, card numbers) removed from what is sent and answered; PII also removes e-mails and phones */
    SENSITIVE_DATA: { ENABLED: boolean; INPUT: boolean; OUTPUT: boolean; PII: boolean };
    /** LLM10: images to other hosts (a way to send data out) and javascript:/data: links removed from the answers */
    OUTPUT_HANDLING: { ENABLED: boolean; ALLOWED_LINK_HOSTS: string[] };
    /**
     * LLM03: the permission of each tool, and the most calls of one tool in one loop. ASK_BEFORE_SENDING (3.2.6, true): a person
     * approves what goes to another service once the model read both text from outside and data of the app
     */
    TOOL_POLICY: { ENABLED: boolean; MAX_CALLS_PER_TOOL: number; ASK_BEFORE_SENDING: boolean };
    /** LLM08: an answer that repeats MIN_WORDS words in a row of the system prompt is replaced */
    SYSTEM_PROMPT_LEAK: { ENABLED: boolean; MIN_WORDS: number };
    /** LLM06: max_tokens lowered to AI.LIMITS.MAX_OUTPUT_TOKENS and at most AI.LIMITS.MAX_MESSAGES messages */
    CONSUMPTION: { ENABLED: boolean };
}

/** Limit of a group of routes (same shape as AI.RATE_LIMIT, see routeRateLimit). */
export interface RouteLimitConfig {
    ENABLED: boolean;
    MAX_REQUESTS: number;
    WINDOW_SECONDS: number;
}

/**
 * One login provider (OAUTH.PROVIDERS.<NAME>: GOOGLE, GITHUB, LINKEDIN, or any provider registered with registerOAuthProvider). CLIENT_SECRET is a secret:
 * set it with TENSHI_OAUTH_<NAME>_CLIENT_SECRET (CLIENT_ID and REDIRECT_URI follow the same pattern).
 */
export interface OAuthProviderConfig {
    /** false (default) = this provider answers 404 (its routes stay mounted; read on every request) */
    ENABLED: boolean;
    CLIENT_ID: string;
    CLIENT_SECRET: string;
    /** The callback of Tenshi registered at the provider: <backend>/auth/oauth/<name>/callback */
    REDIRECT_URI: string;
    /** Empty = the usual ones of the provider (see tenshi/oauth/OAuthProviderRegistry.ts) */
    SCOPES: string[];
    /** PKCE (S256) in the authorization request. Default true */
    PKCE?: boolean;
    /** Optional endpoints; empty = the known ones of the provider (a test server, a regional host) */
    ISSUER?: string;
    AUTHORIZATION_URL?: string;
    TOKEN_URL?: string;
    JWKS_URL?: string;
    /** OAuth 2 providers without an id_token (GitHub): the REST API (https://api.github.com) */
    API_URL?: string;
}

/** Social login with OAuth 2.0 / OpenID Connect (see tenshi/oauth). */
export interface OAuthConfig {
    /** The page of the front end that receives ?code= (or ?error=) after a social login */
    FRONTEND_REDIRECT_URL: string;
    /** Role of the accounts created by a social login ("" = the default role of the database, ROLES.CLIENT_ROLE) */
    DEFAULT_ROLE: string;
    /** false = a social login only works for accounts that already exist */
    ALLOW_SIGNUP: boolean;
    /** How long the provider has to send the user back (the state) */
    STATE_TTL_SECONDS: number;
    /** How long the front end has to exchange the code for the tokens */
    EXCHANGE_CODE_TTL_SECONDS: number;
    /** The most one HTTP call to a provider may take */
    TIMEOUT_MS: number;
    /** How long the signing keys of a provider (JWKS) are reused before they are read again */
    JWKS_CACHE_SECONDS: number;
    RATE_LIMIT: RouteLimitConfig;
    PROVIDERS: Record<string, OAuthProviderConfig>;
}

/** Two-factor authentication with TOTP codes (authenticator apps). */
export interface TwoFactorConfig {
    /** The name the authenticator app shows ("" = COMPANY.NAME) */
    ISSUER: string;
    /**
     * Key of the AES-256-GCM encryption of the TOTP secrets (a secret: TENSHI_TWO_FACTOR_ENCRYPTION_KEY).
     * Changing it makes the 2FA of every user unusable (they must set it up again).
     */
    ENCRYPTION_KEY: string;
    /** How long the challenge of a login waiting for the code lives */
    CHALLENGE_TTL_SECONDS: number;
    /** Wrong codes allowed for one challenge (then the login must start again) */
    MAX_ATTEMPTS: number;
    /** Role codes that must use 2FA: their login asks to set it up, and they cannot turn it off */
    REQUIRED_ROLES: string[];
    /** How many recovery codes are created when 2FA is turned on */
    RECOVERY_CODES: number;
    /** Limit of POST /auth/2fa/verify (and enroll) per client IP */
    RATE_LIMIT: RouteLimitConfig;
}

/** The audit trail (table audit_logs, see tenshi/audit). */
export interface AuditConfig {
    /** false = nothing is written to audit_logs (the GET /audit route still answers) */
    ENABLED: boolean;
    /** Fields stored as "***" (see tenshi/utils/sensitiveFields.ts for the matching rules) */
    MASK_FIELDS: string[];
    /** Rows older than this are deleted by a daily job (0 = keep them forever) */
    RETENTION_DAYS: number;
    /**
     * The security events (logins, revocations, roles, 2FA, passwords, refunds...) are kept longer:
     * this many days (0 = forever). They are written even with ENABLED=false (see tenshi/audit).
     */
    SECURITY_RETENTION_DAYS: number;
}

/** The roles and their permissions (tables roles, permissions and role_permissions, see tenshi/rbac). */
export interface RolesConfig {
    /** The code of the system role admin (created at the first start) */
    ADMIN_ROLE: string;
    /** The code of the system role client: the default role of the new accounts (created at the first start) */
    CLIENT_ROLE: string;
    /**
     * How often (seconds) a process compares the version stamp of the permissions in the database
     * with the one it cached (0 = at every check). The process that changes a permission sees it at once.
     */
    CACHE_CHECK_SECONDS: number;
}

/** The policy of the open sessions of a user (AUTH.SESSIONS). */
export interface AuthSessionsConfig {
    /** 0 = no limit (default). 1 = one session: a login closes the others. N = at most N open sessions. */
    MAX_PER_USER: number;
    /** What a login does when the user already has MAX_PER_USER sessions: close the oldest ones, or refuse the new one (409 too_many_sessions) */
    ON_LIMIT: "close_oldest" | "refuse_new";
}

/** The sign-in route that Tenshi keeps only for apps that come from 1.x (see docs UPGRADING). */
export interface AuthConfig {
    /**
     * true = GET /refresh_token/{refreshToken} (the route of 1.x) works and answers a Deprecation header (the token
     * travels in the URL and can land in access logs). false (default) = it answers 404. Removed in 3.0.
     */
    LEGACY_GET_REFRESH: boolean;
    /**
     * true (default) = a new account is pending until the emailed link confirms it (and the login of a
     * pending account answers 403 account_not_confirmed when the password is right). false = the account
     * is active at once, for projects that do not want the confirmation (config check warns in production).
     */
    REQUIRE_EMAIL_CONFIRMATION: boolean;
    /** How many sessions a user may have open at the same time (see AuthSessionsConfig) */
    SESSIONS: AuthSessionsConfig;
    /** false = POST /auth/register answers 403 registration_disabled (accounts come from an administrator or the social login); default true */
    REGISTRATION_ENABLED: boolean;
    /** How long the link of POST /me/email works, in minutes (default 60) */
    EMAIL_CHANGE_TTL_MINUTES: number;
    /** The limits of POST /auth/resend_confirmation, counted in a window (per email, and per client IP) */
    RESEND_CONFIRMATION: { MAX_PER_EMAIL: number; MAX_PER_IP: number; WINDOW_SECONDS: number };
    /** What a password must follow (register, reset, new users): see tenshi/security/PasswordPolicy.ts */
    PASSWORD_POLICY: PasswordPolicyConfig;
}

/**
 * The password policy (AUTH.PASSWORD_POLICY). The defaults are the rule of 2.1: 8 to 128 characters with a
 * lowercase letter, an uppercase letter, a digit and a symbol. NIST SP 800-63B prefers length over
 * composition rules: lower the REQUIRE_* flags and raise MIN_LENGTH if you follow it (see docs auth).
 */
export interface PasswordPolicyConfig {
    /** 8 to 64. Default 8 (config check warns below 12 in production) */
    MIN_LENGTH: number;
    /** 64 to 1024. Default 128 */
    MAX_LENGTH: number;
    REQUIRE_LOWERCASE: boolean;
    REQUIRE_UPPERCASE: boolean;
    REQUIRE_DIGIT: boolean;
    /** A symbol is anything that is not a letter, a mark, a digit or a space (Unicode aware) */
    REQUIRE_SYMBOL: boolean;
    /** Refuses a password that holds the part before the @ of the email or a part of the name of 4+ characters */
    BLOCK_PERSONAL_INFO: boolean;
    /** Path of a text file with one forbidden password per line (# starts a comment), or null for none */
    BLOCKLIST_FILE: string | null;
}

/** The sessions of the users (table user_sessions, see tenshi/builtin/auth). */
export interface SessionsConfig {
    /** Sessions that ended (or expired) more than this many days ago are deleted by a daily job (0 = keep them) */
    RETENTION_DAYS: number;
    /** An authenticated request writes the last activity of its session at most this often (seconds) */
    ACTIVITY_WRITE_SECONDS: number;
}

/**
 * Multi-tenant (see tenshi/tenancy). Chosen when the project starts (npm run setup prints
 * it) and read once at start: a change needs a restart.
 *
 *   "single" (default)  one organization: everything works as always, at no extra cost.
 *   "multi"             organizations, members and invitations (module organizations); the token
 *                       carries the active organization and GenericRepository filters the rows of
 *                       the tenant entities (defineModule tenantEntities) by it. An existing project
 *                       moves its data first with npm run tenancy:to-multi.
 */
export interface TenancyConfig {
    MODE: "single" | "multi";
    /** The code of the system role of the owners of an organization (created in multi mode, level 70) */
    OWNER_ROLE: string;
    /** The role of a new member when the invitation does not name one (default: ROLES.CLIENT_ROLE) */
    MEMBER_ROLE: string;
    /** Hours an invitation can be accepted (1 to 720) */
    INVITATION_TTL_HOURS: number;
    /** How many times one invitation may be sent again (0 to 50; 0 = never). Every resend makes a new link and a new period */
    INVITATION_MAX_RESENDS: number;
    /** One account, many companies: anyone may create a company of their own at any time (default true; false = invite-only product) */
    USERS_CAN_CREATE_ORGANIZATIONS: boolean;
    /** The most companies one account may own (default 5; 0 = no limit) */
    MAX_OWNED_ORGANIZATIONS: number;
    /** The shape "team": a new account gets a company of its own at sign-up unless it came with an invitation (default false) */
    SIGNUP_CREATES_ORGANIZATION: boolean;
    /** Seats: the plan limit "members" counts active members plus pending invitations (default true; a plan without the limit has no cap) */
    SEATS: boolean;
    /** Each company may edit the role templates marked org_editable and create its own roles at levels 11 to 59 (default false) */
    ORG_CUSTOM_ROLES: boolean;
    /**
     * POST /organization_member/add: a company puts an existing account into itself without an invitation (default false = the route
     * answers 404 like a missing one and the only way in is an invitation the person accepts). Turn it on only where the company owns
     * the accounts (internal tools); its 404 not_found tells whether an email has an account.
     */
    MEMBERS_DIRECT_ADD: boolean;
    /**
     * "Enter as support" (POST /organization/support_session): what the platform super admin may do inside a company on a visit
     * with a reason. "off" = the support routes answer 404 like missing ones; "read" (default) = it sees what the owner sees and
     * changes nothing; "write" = it may act like the owner except hand the company over and close it. Deployment config on purpose
     * (a file, never a screen): a stolen super admin account cannot widen its own access.
     */
    SUPPORT_ACCESS: "off" | "read" | "write";
    /** How long one support visit lasts (5 to 480 minutes, default 60). Deployment config, like SUPPORT_ACCESS */
    SUPPORT_SESSION_MINUTES: number;
    /** The branding of a company: "off", "basic" or "white_label" (see OrganizationBranding.ts) */
    ORG_BRANDING: "off" | "basic" | "white_label";
    /**
     * 2.1q, the custom domain of a company (app.acme.com opens the app with its brand; default false). Only with ORG_BRANDING "white_label"
     * and a CUSTOM_DOMAIN_TARGET: the start refuses it otherwise. The plan of the company needs the feature custom_domain. Turned off, the
     * domains stay saved and stop applying.
     */
    CUSTOM_DOMAINS: boolean;
    /** 2.1q: the name the customers point their CNAME to ("domains.mysaas.com"): it answers with the front end (see DEPLOYMENT.md) */
    CUSTOM_DOMAIN_TARGET: string;
    /**
     * The agency shape (2.1l.2): a company may create client workspaces under it (organizations with parent_id), give its team access to
     * them with rules and hand one over to its client (default false: none of it exists and nothing changes for any company).
     */
    SUB_ACCOUNTS: boolean;
    /**
     * Who pays for the client workspaces of an agency (only with SUB_ACCOUNTS): "parent" (default) = the subscription of the agency covers
     * them (plan limit client_workspaces) and each workspace uses the limits of the plan of the agency; "each" = every workspace pays for
     * itself like any company. Changing it only applies to what comes next: nothing that already happened is rewritten.
     */
    SUB_ACCOUNT_BILLING: "parent" | "each";
    /**
     * Whose AI credits a client workspace its agency pays for (SUB_ACCOUNT_BILLING "parent") uses: "shared" (default) = the ones of the agency, which
     * sees how much each client used; "own" = each workspace has its own wallet and buys its own packs. A live key: it applies to every workspace.
     */
    SUB_ACCOUNT_CREDITS: "shared" | "own";
    /**
     * The most client workspaces one agency may have when the billing module is OFF (default 25; 0 = no limit). With billing on, the plan limit
     * client_workspaces decides, in both billing modes. Only read with SUB_ACCOUNTS.
     */
    MAX_CLIENT_WORKSPACES: number;
    /**
     * 2.1p: what the owners of an agency get when it makes its first client workspace and has no rule yet: "all" (default) = the system
     * writes the rule "owner role -> ROLES.ADMIN_ROLE in every workspace" (audited with via "system_default"); "none" = no rule, the agency
     * writes its own. Only read with SUB_ACCOUNTS; an agency that has rules already is never touched.
     */
    AGENCY_OWNER_ACCESS: "all" | "none";
}

/** Consents, data export and account deletion (see tenshi/privacy). */
export interface PrivacyConfig {
    /** The consent types the API accepts ("terms", "privacy", "marketing"...) */
    CONSENT_TYPES: string[];
    /**
     * The consents every account must have at the CURRENT version of their text ([{ "type": "terms", "version": "2026-01" }]; default [],
     * Tenshi brings no legal texts). Each type must be one of CONSENT_TYPES (checked at start and by config check). POST /auth/register
     * refuses (400 consents_required) a body that lacks one; GET /me/context lists the ones an account still has to accept
     * (consents_missing: a social login, or a new version of a text); GET /app/capabilities shows them as required_consents.
     */
    REQUIRED_CONSENTS: Array<{ type: string; version: string }>;
    /**
     * Accounts with neither password nor 2FA (social login only) confirm a deletion with a recent
     * login: the access token must be younger than this many seconds.
     */
    REAUTH_MAX_AGE_SECONDS: number;
}

interface UrlFilesConfig {
    SAVE_LOGS: string;
    REGEX_JSON: string;
    TEMPLATES_PATH: string;
    EMAIL_LANGUAGES_PATH: string;
}

interface SuperAdminConfig {
    USER_EMAIL: string;
    PASSWORD: string;
    FIRST_NAME: string;
    LAST_NAME: string;
    USERNAME: string;
}

export interface AppConfig {
    COMPANY: CompanyConfig;
    SERVER: ServerConfig;
    LOG: LogConfig;
    DB: DbConfig;
    HTTP_REQUEST: HttpRequestConfig;
    JWT: JwtConfig;
    FILE_STORAGE: FileStorageConfig;
    EMAIL: EmailConfig;
    URL_FILES: UrlFilesConfig;
    SUPER_ADMIN: SuperAdminConfig;
    VECTOR: VectorConfig;
    JOBS: JobsConfig;
    AI: AIConfig;
    OAUTH: OAuthConfig;
    TWO_FACTOR: TwoFactorConfig;
    AUDIT: AuditConfig;
    PRIVACY: PrivacyConfig;
    ROLES: RolesConfig;
    SESSIONS: SessionsConfig;
    AUTH: AuthConfig;
    TENANCY: TenancyConfig;
    QUEUE: QueueConfig;
    WEBHOOKS: WebhooksConfig;
    FEATURE_FLAGS: Record<string, FeatureFlagConfig>;
    PREFERENCES: PreferencesConfig;
    PLANS: PlansConfig;
    PAYMENTS: PaymentsConfig;
    CREDITS: CreditsConfig;
    CACHE: CacheConfig;
    UPLOADS: UploadsConfig;
    NOTIFICATIONS: NotificationsConfig;
    OPENAPI: OpenApiConfig;
    EMBEDDINGS: EmbeddingsConfig;
    MATCHER: MatcherConfig;
    MCP: McpConfig;
    REPORTS: ReportsConfig;
    SCHEDULES: SchedulesConfig;
    CUSTOMER_CHAT: CustomerChatConfig;
    LEADS: LeadsConfig;
    /**
     * The modules that are on: { "payments": true, "ai": false } (see tenshi/modules). A module it does
     * not name uses its default. The single place that turns a module on or off.
     */
    MODULES: Record<string, boolean>;
    UDC: UdcConfig;
}

/** Name of the tracked development configuration (only localhost values, never real secrets). */
export const DEV_CONFIG_FILE = "tenshi-config.json";
/** Name of the production configuration (never committed: it is in .gitignore). */
export const PROD_CONFIG_FILE = "tenshi-config.prod.json";

/**
 * Root folder of the application: the project folder when running the TypeScript sources,
 * or the "build" folder when running the compiled JavaScript.
 */
export const APP_ROOT = path.resolve(__dirname, "../..");

/** Folders where configuration and data files are searched, in order. */
export function defaultSearchDirs(): string[] {
    const dirs = [process.cwd(), APP_ROOT];
    // Compiled code lives in <project>/build: also look in the project folder
    if (path.basename(APP_ROOT) === "build") {
        dirs.push(path.resolve(APP_ROOT, ".."));
    }
    return [...new Set(dirs)];
}

/** A name of an environment: lower case words (local, dev, staging, prod, qa-2...). */
export const ENVIRONMENT_NAME = /^[a-z][a-z0-9_-]{0,29}$/;

/** The file of an environment: "staging" is tenshi-config.staging.json. */
export function environmentConfigFile(name: string): string {
    return `tenshi-config.${name}.json`;
}

/**
 * The environment TENSHI_ENV names ("local", "dev", "staging", "prod"...), or null when it is not set.
 * Throws for a name that is not a plain word, so a value can never point outside the project.
 */
export function activeEnvironment(env: NodeJS.ProcessEnv = process.env): string | null {
    const raw = (env.TENSHI_ENV ?? "").trim().toLowerCase();
    if (raw === "") {
        return null;
    }
    if (!ENVIRONMENT_NAME.test(raw)) {
        throw new Error("TENSHI_ENV must be a lower case word such as local, dev, staging or prod (letters, digits, - and _)");
    }
    return raw;
}

/**
 * Resolves the configuration file to load.
 *
 * Order:
 *  1. the explicit path given to ConfigManager.getInstance(path) (backward compatible);
 *  2. the TENSHI_CONFIG environment variable (absolute, or relative to the working folder);
 *  3. TENSHI_ENV: tenshi-config.<environment>.json (tenshi-config.staging.json for TENSHI_ENV=staging);
 *  4. tenshi-config.prod.json when NODE_ENV=production, tenshi-config.json otherwise.
 * The files of 3 and 4 are searched in the working folder and then in the application folder.
 */
export function resolveConfigPath(explicitPath?: string | null,
                                  env: NodeJS.ProcessEnv = process.env,
                                  searchDirs: string[] = defaultSearchDirs()): string {
    if (explicitPath) {
        return path.resolve(explicitPath);
    }

    if (env.TENSHI_CONFIG && env.TENSHI_CONFIG.trim() !== "") {
        return path.resolve(env.TENSHI_CONFIG.trim());
    }

    const environment = activeEnvironment(env);
    const fileName = environment !== null ? environmentConfigFile(environment)
        : env.NODE_ENV === "production" ? PROD_CONFIG_FILE : DEV_CONFIG_FILE;
    for (const dir of searchDirs) {
        const candidate = path.join(dir, fileName);
        if (fs.existsSync(candidate)) {
            return candidate;
        }
    }

    // Not found: return the first candidate so the error message says where it was expected
    return path.join(searchDirs[0] ?? process.cwd(), fileName);
}

/**
 * Resolves a data file path of the configuration (regex.json...).
 * Absolute paths are used as they are; relative paths are searched in the working
 * folder and then in the application folder (so the compiled build finds its copies).
 */
export function resolveAppFile(filePath: string, searchDirs: string[] = defaultSearchDirs()): string {
    if (path.isAbsolute(filePath) && fs.existsSync(filePath)) {
        return filePath;
    }
    // "/tenshi/data/json/regex.json" was historically used as a project-relative path
    const relative = filePath.replace(/^[\\/]+/, "");
    for (const dir of searchDirs) {
        const candidate = path.resolve(dir, relative);
        if (fs.existsSync(candidate)) {
            return candidate;
        }
    }
    return path.resolve(searchDirs[0] ?? process.cwd(), relative);
}

type OverrideType = "string" | "number" | "boolean";

/**
 * Environment variables that override sensitive or deployment-specific keys.
 * Values are never logged; only the variable names that were applied.
 */
export const ENV_OVERRIDES: ReadonlyArray<[string, string, OverrideType]> = Object.freeze([
    ["TENSHI_PORT", "SERVER.PORT", "number"],
    ["TENSHI_SECRET_API_KEY", "SERVER.SECRET_API_KEY", "string"],
    ["TENSHI_DB_TYPE", "DB.TYPE", "string"],
    ["TENSHI_DB_HOST", "DB.HOST", "string"],
    ["TENSHI_DB_PORT", "DB.PORT", "number"],
    ["TENSHI_DB_USER", "DB.USER", "string"],
    ["TENSHI_DB_PASSWORD", "DB.PASSWORD", "string"],
    ["TENSHI_DB_NAME", "DB.NAME", "string"],
    ["TENSHI_JWT_MAIN_SECRET", "JWT.MAIN_TOKEN.SECRET_KEY", "string"],
    ["TENSHI_JWT_REFRESH_SECRET", "JWT.REFRESH_TOKEN.SECRET_KEY", "string"],
    ["TENSHI_JWT_FORGOT_SECRET", "JWT.FORGOT_PASS_TOKEN.SECRET_KEY", "string"],
    ["TENSHI_JWT_REGISTER_SECRET", "JWT.REGISTER_TOKEN.SECRET_KEY", "string"],
    ["TENSHI_SUPER_ADMIN_EMAIL", "SUPER_ADMIN.USER_EMAIL", "string"],
    ["TENSHI_SUPER_ADMIN_PASSWORD", "SUPER_ADMIN.PASSWORD", "string"],
    ["TENSHI_EMAIL_AUTH_USER", "EMAIL.AUTH_USER", "string"],
    ["TENSHI_EMAIL_AUTH_PASSWORD", "EMAIL.AUTH_PASSWORD", "string"],
    ["TENSHI_EMAIL_FROM", "EMAIL.EMAIL_FROM", "string"],
    ["TENSHI_EMAIL_RESEND_API_KEY", "EMAIL.RESEND_API_KEY", "string"],
    ["TENSHI_EMAIL_RESEND_WEBHOOK_SECRET", "EMAIL.RESEND_WEBHOOK_SECRET", "string"],
    ["TENSHI_EMAIL_BREVO_API_KEY", "EMAIL.BREVO_API_KEY", "string"],
    ["TENSHI_TRUSTED_PROXY_KEY", "SERVER.TRUSTED_CLIENT_IP.PROXY_KEY", "string"],
    ["TENSHI_AWS_BUCKET_NAME", "FILE_STORAGE.AWS.BUCKET_NAME", "string"],
    ["TENSHI_AWS_ACCESS_KEY", "FILE_STORAGE.AWS.ACCESS_KEY", "string"],
    ["TENSHI_AWS_SECRET_ACCESS_KEY", "FILE_STORAGE.AWS.SECRET_ACCESS_KEY", "string"],
    ["TENSHI_TWO_FACTOR_ENCRYPTION_KEY", "TWO_FACTOR.ENCRYPTION_KEY", "string"],
    ["TENSHI_WEBHOOKS_ENCRYPTION_KEY", "WEBHOOKS.ENCRYPTION_KEY", "string"],
    ["TENSHI_MCP_ENCRYPTION_KEY", "MCP.ENCRYPTION_KEY", "string"],
    ["TENSHI_REDIS_URL", "CACHE.REDIS.URL", "string"],
    ["TENSHI_UPLOADS_SIGNING_SECRET", "UPLOADS.SIGNING_SECRET", "string"],
]);

/** Writes [value] at [dottedPath] of [target] ("TENANCY.SEATS"), making the groups that are missing. */
export function setAtPath(target: any, dottedPath: string, value: unknown): void {
    const keys = dottedPath.split(".");
    let current = target;
    for (let i = 0; i < keys.length - 1; i++) {
        if (current[keys[i]] === undefined || current[keys[i]] === null || typeof current[keys[i]] !== "object") {
            current[keys[i]] = {};
        }
        current = current[keys[i]];
    }
    current[keys[keys.length - 1]] = value;
}

/** The value at [dottedPath] of [source], or undefined. */
export function getAtPath(source: any, dottedPath: string): unknown {
    return dottedPath.split(".").reduce((acc: any, key) => (acc == null ? undefined : acc[key]), source);
}

function convertEnvValue(raw: string, type: OverrideType, envName: string): string | number | boolean {
    if (type === "number") {
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) {
            throw new Error(`Environment variable ${envName} must be a number`);
        }
        return parsed;
    }
    if (type === "boolean") {
        return /^(1|true|yes|on)$/i.test(raw.trim());
    }
    return raw;
}

/** Type of a generic override, deduced from the value already in the config. */
function inferType(current: unknown): OverrideType | "json" {
    if (typeof current === "number") return "number";
    if (typeof current === "boolean") return "boolean";
    if (Array.isArray(current) || (current !== null && typeof current === "object")) return "json";
    return "string";
}

/**
 * Applies the environment overrides to [config] (in place):
 *  - the explicit names of ENV_OVERRIDES (TENSHI_DB_PASSWORD, TENSHI_JWT_MAIN_SECRET...);
 *  - any key with the generic form TENSHI__SECTION__KEY (double underscore = one level),
 *    for example TENSHI__LOG__LOG_FILE=false or TENSHI__SERVER__RATE_LIMIT__ENABLED=false.
 *
 * @returns the names of the variables that were applied (never their values)
 */
/**
 * TENSHI_AI_<PROVIDER>_API_KEY and TENSHI_AI_<PROVIDER>_BASE_URL set AI.PROVIDERS.<PROVIDER>.API_KEY /
 * BASE_URL (TENSHI_AI_OPENAI_API_KEY, TENSHI_AI_ANTHROPIC_API_KEY, TENSHI_AI_OPENAI_COMPATIBLE_BASE_URL...).
 * The provider list is open (any OpenAI-compatible server), so these names are matched by pattern.
 */
const AI_PROVIDER_ENV = /^TENSHI_AI_([A-Z0-9_]+?)_(API_KEY|BASE_URL)$/;

/**
 * TENSHI_OAUTH_<PROVIDER>_CLIENT_ID / _CLIENT_SECRET / _REDIRECT_URI set OAUTH.PROVIDERS.<PROVIDER>.*
 * (TENSHI_OAUTH_GOOGLE_CLIENT_SECRET...), the same pattern as the keys of the AI providers.
 */
const OAUTH_PROVIDER_ENV = /^TENSHI_OAUTH_([A-Z0-9_]+?)_(CLIENT_ID|CLIENT_SECRET|REDIRECT_URI)$/;

/**
 * The keys of the payment providers: TENSHI_PAYMENTS_<PROVIDER>_<KEY> sets PAYMENTS.PROVIDERS.<PROVIDER>.<KEY>
 * (TENSHI_PAYMENTS_STRIPE_SECRET_KEY, TENSHI_PAYMENTS_PAYPAL_CLIENT_SECRET, TENSHI_PAYMENTS_TILOPAY_API_PASSWORD...).
 */
const PAYMENT_PROVIDER_ENV = /^TENSHI_PAYMENTS_([A-Z0-9]+)_(SECRET_KEY|PUBLISHABLE_KEY|WEBHOOK_SECRET|CLIENT_ID|CLIENT_SECRET|WEBHOOK_ID|API_USER|API_PASSWORD|API_KEY)$/;

/** What the installer writes in .env where a value is still missing. It is never a value: a provider with it is one without its key. */
export const ENV_PLACEHOLDER = "CHANGE_ME";

export function applyEnvOverrides(config: any, environment: NodeJS.ProcessEnv = process.env): string[] {
    const applied: string[] = [];
    const env = Object.fromEntries(Object.entries(environment).filter(([, value]) => value !== ENV_PLACEHOLDER)) as NodeJS.ProcessEnv;

    for (const [envName, dottedPath, type] of ENV_OVERRIDES) {
        const raw = env[envName];
        if (raw === undefined) continue;
        setAtPath(config, dottedPath, convertEnvValue(raw, type, envName));
        applied.push(envName);
    }

    for (const envName of Object.keys(env).sort()) {
        const match = envName.match(AI_PROVIDER_ENV);
        const raw = env[envName];
        if (!match || raw === undefined) continue;
        setAtPath(config, `AI.PROVIDERS.${match[1]}.${match[2]}`, raw);
        applied.push(envName);
    }

    for (const envName of Object.keys(env).sort()) {
        const match = envName.match(OAUTH_PROVIDER_ENV);
        const raw = env[envName];
        if (!match || raw === undefined) continue;
        setAtPath(config, `OAUTH.PROVIDERS.${match[1]}.${match[2]}`, raw);
        applied.push(envName);
    }

    for (const envName of Object.keys(env).sort()) {
        const match = envName.match(PAYMENT_PROVIDER_ENV);
        const raw = env[envName];
        if (!match || raw === undefined) continue;
        setAtPath(config, `PAYMENTS.PROVIDERS.${match[1]}.${match[2]}`, raw);
        applied.push(envName);
    }

    for (const envName of Object.keys(env).sort()) {
        if (!envName.startsWith("TENSHI__")) continue;
        const raw = env[envName];
        if (raw === undefined) continue;
        const dottedPath = envName.slice("TENSHI__".length).split("__").filter(Boolean).join(".");
        if (dottedPath === "") continue;

        const type = inferType(getAtPath(config, dottedPath));
        let value: unknown;
        if (type === "json") {
            try {
                value = JSON.parse(raw);
            } catch {
                throw new Error(`Environment variable ${envName} must be valid JSON`);
            }
        } else {
            value = convertEnvValue(raw, type, envName);
        }
        setAtPath(config, dottedPath, value);
        applied.push(envName);
    }

    return applied;
}

/**
 * The core sections as a small configuration file leaves them out (the installer writes only the core and the
 * modules that were chosen): every key a core section needs has a default here, and the defaults are the safe ones
 * (no debugging, no secrets). A key the file has is never changed.
 */
export const CORE_DEFAULTS: Readonly<Record<string, Record<string, any>>> = Object.freeze({
    COMPANY: {
        NAME: "My App", LOGO: "", BACKEND_HOST: "http://localhost:3000/", FRONT_END_HOST: "http://localhost:3001/",
        LOGIN_URL: "http://localhost:3001/", RESET_PASSWORD_URL: "password_reset/", MAIN_COLOR: "#0DA5FF",
        BACKGROUND_COLOR: "#FFFFFF", LANDING_PAGE: "",
    },
    SERVER: {
        PORT: 3000, SECRET_API_KEY: "", VALIDATE_API_KEY: true, IS_DEBUGGING: false, FAIL_LOGIN_MAX_NUMBER: 3,
        DEFAULT_LANGUAGE: "en", FORMAT_DATE: "en-US", IN_MAINTENANCE: false,
    },
    SUPER_ADMIN: { USER_EMAIL: "admin@example.com", PASSWORD: "", FIRST_NAME: "Admin", LAST_NAME: "User", USERNAME: "admin" },
    DB: { TYPE: "mariadb", HOST: "localhost", PORT: 3306, USER: "root", PASSWORD: "", NAME: "tenshi" },
    URL_FILES: {
        SAVE_LOGS: "../../logs", TEMPLATES_PATH: "../templates", EMAIL_LANGUAGES_PATH: "../data/json/emailMessages",
        REGEX_JSON: "/tenshi/data/json/regex.json",
    },
    LOG: { LOG_SERVER: true, LOG_TRACEABILLITY: true, LOG_DATABASE: true, LOG_FILE: true, LOG_MIDDLEWARE: false },
});

/** The token kinds of JWT and how long each one lasts when the file does not say (their secrets are never defaulted). */
const JWT_EXPIRES: Readonly<Record<string, string>> = Object.freeze({
    MAIN_TOKEN: "30000s", REFRESH_TOKEN: "1d", FORGOT_PASS_TOKEN: "900s", REGISTER_TOKEN: "1d",
});

/** The routes every project needs without a JWT (login, register, recovery...): used when the file has no list at all. */
export const CORE_ROUTES_WITHOUT_JWT: ReadonlyArray<string> = Object.freeze([
    "/auth/login", "/auth/register", "/auth/recover_user", "/auth/refresh_token", "/refresh_token/:refreshToken",
    "/confirmation_register/:registerToken", "/active_user/:registerToken", "/forgot_password",
    "/verify_forgot_password/:forgotPassToken", "/reset_password/:forgotPassToken",
]);

/** The routes of the core that also skip the x-api-key header (the links of the emails). */
export const CORE_ROUTES_WITHOUT_API_KEY: ReadonlyArray<string> = Object.freeze([
    "/confirmation_register/:registerToken", "/verify_forgot_password/:forgotPassToken", "/active_user/:registerToken",
]);

/** Fills what a core section lacks (see CORE_DEFAULTS). Keys the file has stay as they are. */
function fillCoreDefaults(config: any): void {
    for (const [section, defaults] of Object.entries(CORE_DEFAULTS)) {
        config[section] = { ...defaults, ...objectOrEmpty(config[section]) };
    }
    config.JWT = objectOrEmpty(config.JWT);
    for (const [kind, expire] of Object.entries(JWT_EXPIRES)) {
        config.JWT[kind] = { EXPIRE: expire, SECRET_KEY: "", ...objectOrEmpty(config.JWT[kind]) };
    }
    // The public routes: a file that has the section keeps its lists as they are (a list it leaves out stays empty)
    if (Object.keys(objectOrEmpty(config.HTTP_REQUEST)).length === 0) {
        config.HTTP_REQUEST = { REQUEST_WITHOUT_JWT: [...CORE_ROUTES_WITHOUT_JWT], REQUEST_WITHOUT_API_KEY: [...CORE_ROUTES_WITHOUT_API_KEY] };
    }
}

/**
 * Fills the keys added in newer versions with safe defaults, so older configuration
 * files keep working. The keys removed in 2.0 are not read (see REMOVED_CONFIG_KEYS).
 */
export function normalizeConfig(config: any): AppConfig {
    fillCoreDefaults(config);
    config.SERVER = config.SERVER ?? {};
    config.SUPER_ADMIN = config.SUPER_ADMIN ?? {};
    config.HTTP_REQUEST = config.HTTP_REQUEST ?? {};

    config.SERVER.SUPER_ADMIN_ROLE = config.SERVER.SUPER_ADMIN_ROLE ?? null;

    config.SERVER.TRUST_PROXY = config.SERVER.TRUST_PROXY ?? false;
    config.SERVER.CONFIG_HOT_RELOAD = flag(config.SERVER.CONFIG_HOT_RELOAD, true);
    config.SERVER.ENABLE_HELMET = config.SERVER.ENABLE_HELMET ?? true;

    if (!config.SERVER.RATE_LIMIT) {
        config.SERVER.RATE_LIMIT = { ENABLED: true, MAX_REQUESTS: 10, WINDOW_SECONDS: 1, SKIP_PRIVATE_IPS: false };
    }

    if (!config.SERVER.CORS) {
        config.SERVER.CORS = { MODE: "enforce", ALLOWED_ORIGINS: [], ALLOW_CREDENTIALS: true };
    }

    // The modules (one switch each)
    config.MODULES = normalizeModulesConfig(config);

    config.HTTP_REQUEST.REQUEST_WITHOUT_JWT = config.HTTP_REQUEST.REQUEST_WITHOUT_JWT ?? [];
    config.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY = config.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY ?? [];

    // Phase 2: pagination cap, lockout, shutdown, rate limit store
    config.SERVER.MAX_PAGE_SIZE = positiveNumber(config.SERVER.MAX_PAGE_SIZE, 200);
    config.HTTP_REQUEST.PAGE_SIZE = positiveNumber(config.HTTP_REQUEST.PAGE_SIZE, 50);
    config.HTTP_REQUEST.PAGE_OFFSET = positiveNumber(config.HTTP_REQUEST.PAGE_OFFSET, 1);
    config.SERVER.FAIL_LOGIN_LOCK_MINUTES = nonNegativeNumber(config.SERVER.FAIL_LOGIN_LOCK_MINUTES, 15);
    config.SERVER.SHUTDOWN_TIMEOUT_MS = positiveNumber(config.SERVER.SHUTDOWN_TIMEOUT_MS, 15000);
    config.SERVER.RATE_LIMIT.STORE = config.SERVER.RATE_LIMIT.STORE === "database" ? "database" : "memory";
    config.SERVER.SIGN_IN_RATE_LIMIT = routeLimit(config.SERVER.SIGN_IN_RATE_LIMIT, 60, 60);
    config.SERVER.SCOPED_API_KEYS = Array.isArray(config.SERVER.SCOPED_API_KEYS) ? config.SERVER.SCOPED_API_KEYS : [];
    config.SERVER.API_KEYS = normalizeApiKeys(config.SERVER.API_KEYS);
    config.SERVER.TRUSTED_CLIENT_IP = {
        ENABLED: false, HEADER: "x-client-ip", PROXY_KEY_HEADER: "x-proxy-key", PROXY_KEY: "",
        ...(config.SERVER.TRUSTED_CLIENT_IP ?? {}),
    };

    // Database: migrations instead of synchronize (older configs synchronized at every start)
    config.DB = config.DB ?? {};
    config.DB.SYNCHRONIZE = flag(config.DB.SYNCHRONIZE, false);
    config.DB.MIGRATIONS_RUN = flag(config.DB.MIGRATIONS_RUN, false);
    config.DB.CONNECTION_LIMIT = positiveNumber(config.DB.CONNECTION_LIMIT, 10);
    // Deadlocks and lock timeouts try the transaction again (tenshi/persistance/Transaction.ts)
    config.DB.TRANSACTION_RETRIES = Math.min(10, Math.floor(nonNegativeNumber(config.DB.TRANSACTION_RETRIES, 2)));
    config.DB.TRANSACTION_RETRY_DELAY_MS = nonNegativeNumber(config.DB.TRANSACTION_RETRY_DELAY_MS, 50);

    // Token revocation shared by every process (database) unless asked otherwise
    config.JWT = config.JWT ?? {};
    config.JWT.REVOCATION_STORE = config.JWT.REVOCATION_STORE === "memory" ? "memory" : "database";
    config.JWT.REVOCATION_CACHE_SECONDS = nonNegativeNumber(config.JWT.REVOCATION_CACHE_SECONDS, 5);
    // Refresh token rotation: on unless turned off (see JWT.REFRESH_TOKEN.ROTATE)
    config.JWT.REFRESH_TOKEN.ROTATE = flag(config.JWT.REFRESH_TOKEN.ROTATE, true);
    config.JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS = Math.min(60, Math.floor(nonNegativeNumber(config.JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS, 10)));

    // Files: a local folder unless S3 is configured (older configs only had the AWS block)
    config.FILE_STORAGE = config.FILE_STORAGE ?? {};
    config.FILE_STORAGE.GENERAL = config.FILE_STORAGE.GENERAL ?? { MAX_FILE_SIZE: 50 };
    config.FILE_STORAGE.AWS = config.FILE_STORAGE.AWS ?? {};
    if (config.FILE_STORAGE.PROVIDER !== "s3" && config.FILE_STORAGE.PROVIDER !== "local") {
        config.FILE_STORAGE.PROVIDER = config.FILE_STORAGE.AWS.BUCKET_NAME ? "s3" : "local";
    }
    config.FILE_STORAGE.LOCAL = { PATH: "storage/files", ...(config.FILE_STORAGE.LOCAL ?? {}) };

    // Email: generic SMTP by default; no provider is assumed
    config.EMAIL = config.EMAIL ?? {};
    if (!(EMAIL_PROVIDERS as readonly string[]).includes(config.EMAIL.PROVIDER)) {
        config.EMAIL.PROVIDER = "smtp";
    }
    config.EMAIL.HOST = config.EMAIL.HOST ?? "";
    config.EMAIL.PORT = positiveNumber(config.EMAIL.PORT, 587);
    config.EMAIL.SECURE = flag(config.EMAIL.SECURE, false);
    config.EMAIL.AUTH_USER = config.EMAIL.AUTH_USER ?? "";
    config.EMAIL.EMAIL_FROM = config.EMAIL.EMAIL_FROM ?? "";
    config.EMAIL.AUTH_PASSWORD = config.EMAIL.AUTH_PASSWORD ?? "";
    config.EMAIL.BREVO_API_KEY = config.EMAIL.BREVO_API_KEY ?? "";
    config.EMAIL.RESEND_API_KEY = config.EMAIL.RESEND_API_KEY ?? "";
    config.EMAIL.RESEND_WEBHOOK_SECRET = config.EMAIL.RESEND_WEBHOOK_SECRET ?? "";
    config.EMAIL.OUTBOX_DIR = typeof config.EMAIL.OUTBOX_DIR === "string" && config.EMAIL.OUTBOX_DIR.trim() !== "" ? config.EMAIL.OUTBOX_DIR : "./.tenshi/outbox";
    config.EMAIL.WELCOME_EMAIL = flag(config.EMAIL.WELCOME_EMAIL, false);
    config.EMAIL.NEW_DEVICE_ALERT = flag(config.EMAIL.NEW_DEVICE_ALERT, false);
    config.EMAIL.ANNOUNCEMENT_CONSENT = typeof config.EMAIL.ANNOUNCEMENT_CONSENT === "string" ? config.EMAIL.ANNOUNCEMENT_CONSENT.trim() : "";
    const newsletter = config.EMAIL.NEWSLETTER ?? {};
    config.EMAIL.NEWSLETTER = {
        ENABLED: flag(newsletter.ENABLED, false),
        CONSENT_VERSION: ["string", "number"].includes(typeof newsletter.CONSENT_VERSION) && String(newsletter.CONSENT_VERSION).trim() !== ""
            ? String(newsletter.CONSENT_VERSION).trim() : "2026-01",
    };
    const text = (value: unknown, fallback: string): string => typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
    const brand = config.EMAIL.BRAND ?? {};
    config.EMAIL.BRAND = {
        NAME: text(brand.NAME, ""), LOGO_URL: text(brand.LOGO_URL, ""), ACCENT: text(brand.ACCENT, "#38BDF8"),
        ACCENT_TEXT: text(brand.ACCENT_TEXT, "auto"), HEADER_BACKGROUND: text(brand.HEADER_BACKGROUND, "#05070A"),
        FOOTER_TEXT: text(brand.FOOTER_TEXT, ""),
    };
    const links = config.EMAIL.LINKS ?? {};
    config.EMAIL.LINKS = {
        MODE: links.MODE === "backend" ? "backend" : "frontend",
        CONFIRM_ACCOUNT: text(links.CONFIRM_ACCOUNT, "/confirm/{token}"), RESET_PASSWORD: text(links.RESET_PASSWORD, "/reset-password/{token}"),
        CONFIRM_EMAIL: text(links.CONFIRM_EMAIL, "/confirm-email/{token}"), UNSUBSCRIBE: text(links.UNSUBSCRIBE, "/unsubscribe/{token}"),
        LOGIN: text(links.LOGIN, ""), ACCEPT_INVITATION: text(links.ACCEPT_INVITATION, "/accept-invitation/{token}"),
        FORGOT_PASSWORD: text(links.FORGOT_PASSWORD, "/forgot-password"), BILLING: text(links.BILLING, "/billing"),
        PLANS: text(links.PLANS, "/billing/plans"), COMPANIES: text(links.COMPANIES, "/account/companies"), BRAND: text(links.BRAND, "/org/brand"),
        REVIEW_PAYMENT: text(links.REVIEW_PAYMENT, "/platform/payments/{id}"), CREDITS: text(links.CREDITS, "/credits"),
    };

    // AI: off unless the configuration turns it on (older configs have no AI section)
    config.AI = normalizeAIConfig(config.AI);

    // Security and privacy: safe defaults when the sections are missing (1.x and 2.0 configs)
    config.OAUTH = normalizeOAuthConfig(config.OAUTH);
    config.TWO_FACTOR = normalizeTwoFactorConfig(config.TWO_FACTOR);
    config.AUDIT = normalizeAuditConfig(config.AUDIT);
    config.PRIVACY = normalizePrivacyConfig(config.PRIVACY);
    // The roles in the database and the sessions of the users
    config.ROLES = normalizeRolesConfig(config.ROLES);
    config.SESSIONS = normalizeSessionsConfig(config.SESSIONS);
    config.AUTH = normalizeAuthConfig(config.AUTH);
    // Single or multi-tenant (after ROLES: the member role defaults to the client role)
    config.TENANCY = normalizeTenancyConfig(config.TENANCY, config.ROLES);
    // The public routes of these flows, also for configs written before them (only added when missing)
    addMissingEntries(config.HTTP_REQUEST.REQUEST_WITHOUT_JWT, SECURITY_ROUTES_WITHOUT_JWT);
    addMissingEntries(config.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY, SECURITY_ROUTES_WITHOUT_API_KEY);

    // Queue, webhooks, feature flags, preferences, plans and payments (safe defaults when missing)
    config.EMAIL.USE_QUEUE = flag(config.EMAIL.USE_QUEUE, false);
    config.QUEUE = normalizeQueueConfig(config.QUEUE);
    config.WEBHOOKS = normalizeWebhooksConfig(config.WEBHOOKS);
    config.FEATURE_FLAGS = normalizeFeatureFlags(config.FEATURE_FLAGS);
    config.PREFERENCES = normalizePreferencesConfig(config.PREFERENCES);
    config.PLANS = normalizePlansConfig(config.PLANS);
    config.PAYMENTS = normalizePaymentsConfig(config.PAYMENTS);
    // The credits of the AI
    config.CREDITS = normalizeCreditsConfig(config.CREDITS);
    // The cache
    config.CACHE = normalizeCacheConfig(config.CACHE);
    // Large files
    config.UPLOADS = normalizeUploadsConfig(config.UPLOADS);
    // The types of the notifications
    config.NOTIFICATIONS = normalizeNotificationsConfig(config.NOTIFICATIONS);
    // The contract of the API
    config.OPENAPI = normalizeOpenApiConfig(config.OPENAPI);
    // The embeddings and the thresholds of the semantic matcher
    config.EMBEDDINGS = normalizeEmbeddingsConfig(config.EMBEDDINGS);
    config.MATCHER = normalizeMatcherConfig(config.MATCHER);
    // The Model Context Protocol (module mcp)
    config.MCP = normalizeMcpConfig(config.MCP);
    config.REPORTS = normalizeReportsConfig(config.REPORTS);
    config.SCHEDULES = normalizeSchedulesConfig(config.SCHEDULES);
    config.CUSTOMER_CHAT = normalizeCustomerChatConfig(config.CUSTOMER_CHAT);
    config.LEADS = normalizeLeadsConfig(config.LEADS);
    addMissingEntries(config.HTTP_REQUEST.REQUEST_WITHOUT_JWT, BILLING_ROUTES_WITHOUT_JWT);
    addMissingEntries(config.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY, BILLING_ROUTES_WITHOUT_API_KEY);
    addMissingEntries(config.HTTP_REQUEST.REQUEST_WITHOUT_JWT, FILE_ROUTES_WITHOUT_JWT);
    addMissingEntries(config.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY, FILE_ROUTES_WITHOUT_API_KEY);
    addMissingEntries(config.HTTP_REQUEST.REQUEST_WITHOUT_JWT, OPENAPI_ROUTES_WITHOUT_JWT);
    addMissingEntries(config.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY, OPENAPI_ROUTES_WITHOUT_API_KEY);
    addMissingEntries(config.HTTP_REQUEST.REQUEST_WITHOUT_JWT, MCP_ROUTES_WITHOUT_JWT);
    addMissingEntries(config.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY, MCP_ROUTES_WITHOUT_API_KEY);
    addMissingEntries(config.HTTP_REQUEST.REQUEST_WITHOUT_JWT, CUSTOMER_CHAT_ROUTES_WITHOUT_JWT);
    addMissingEntries(config.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY, CUSTOMER_CHAT_ROUTES_WITHOUT_API_KEY);
    addMissingEntries(config.HTTP_REQUEST.REQUEST_WITHOUT_JWT, LEAD_ROUTES_WITHOUT_JWT);

    // Optional features
    config.VECTOR = {
        DIMENSIONS: 384, DISTANCE: "cosine", M: 8, MAX_LIMIT: 100,
        ...(config.VECTOR ?? {}),
    };
    config.VECTOR.DIMENSIONS = positiveNumber(config.VECTOR.DIMENSIONS, 384);
    config.VECTOR.M = positiveNumber(config.VECTOR.M, 8);
    config.VECTOR.MAX_LIMIT = positiveNumber(config.VECTOR.MAX_LIMIT, 100);
    config.VECTOR.DISTANCE = config.VECTOR.DISTANCE === "euclidean" ? "euclidean" : "cosine";
    config.JOBS = { ENABLED: true, TIMEZONE: "UTC", ...(config.JOBS ?? {}) };
    config.JOBS.ENABLED = flag(config.JOBS.ENABLED, true);
    config.SERVER.TRUSTED_CLIENT_IP.ENABLED = flag(config.SERVER.TRUSTED_CLIENT_IP.ENABLED, false);

    // The types of the UDC lists of the application
    config.UDC = normalizeUdcConfig(config.UDC);

    return config as AppConfig;
}

/**
 * The keys of the configuration that 1.x read and 2.0 does not: key -> what replaces it. Nothing
 * reads them any more; the start only warns when the file still has one (see removedConfigKeysIn).
 */
export const REMOVED_CONFIG_KEYS: Readonly<Record<string, string>> = Object.freeze({
    "AI.ENABLED": "MODULES.ai",
    "OAUTH.ENABLED": "MODULES.oauth",
    "PAYMENTS.ENABLED": "MODULES.payments",
    "WEBHOOKS.ENABLED": "MODULES.webhooks",
    "QUEUE.ENABLED": "MODULES.queue",
    "VECTOR.ENABLED": "MODULES.vector",
    "SERVER.MAX_REQUEST_PER_SECOND": "SERVER.RATE_LIMIT (MAX_REQUESTS and WINDOW_SECONDS)",
    "SUPER_ADMIN.ROLE_CODE": "SERVER.SUPER_ADMIN_ROLE",
    "SERVER.CUSTOMER_REGULAR_ROLE": "ROLES.CLIENT_ROLE (the default role is_default of the database)",
    "EMAIL.SERVICE": "EMAIL.HOST, EMAIL.PORT and EMAIL.SECURE of your provider",
    "URL_FILES.ROLES_JSON": "the roles live in the database (npm run roles:import -- <roles.json> brings an old file in)",
    "ROLES.SOURCE": "nothing: the roles always come from the database",
    "TEST.ROLE_TEST": "nothing: it was only used by a unit test",
    "AI.RAG.HYBRID": "nothing: the RAG (module rag) is hybrid whenever the module embeddings is on, and by keywords otherwise",
    "AI.CHAT.SYSTEM_PROMPT": "the prompt \"ai.chat\" of the registry of prompts (tenshi/ai/prompts/seeds/ai.chat.md, and versions in the database with the module prompts)",
});

/** The defaults of the modules of the framework when MODULES does not name them. */
export const DEFAULT_MODULE_SWITCHES: Readonly<Record<string, boolean>> = Object.freeze({
    ai: false, oauth: false, payments: false, webhooks: false, queue: true, vector: false,
});

/**
 * MODULES with lower case names and true/false values ("payments": true). The defaults of the
 * framework modules fill the ones MODULES does not name. MODULES is the only place that is read.
 */
export function normalizeModulesConfig(config: any): Record<string, boolean> {
    const modules: Record<string, boolean> = {};
    for (const [name, value] of Object.entries(objectOrEmpty(config?.MODULES))) {
        // An environment variable gives upper case names (TENSHI__MODULES__PAYMENTS=false)
        const enabled = flag(value, false);
        modules[name.toLowerCase()] = typeof value === "boolean" || typeof value === "string" || typeof value === "number" ? enabled : false;
    }
    for (const [name, value] of Object.entries(DEFAULT_MODULE_SWITCHES)) {
        if (modules[name] === undefined) modules[name] = value;
    }
    return modules;
}

/** The removed keys that [raw] (the file as written) still has, with what replaces each one. */
export function removedConfigKeysIn(raw: any): Array<{ key: string; replacement: string }> {
    return Object.entries(REMOVED_CONFIG_KEYS)
        .filter(([dotted]) => getAtPath(raw, dotted) !== undefined)
        .map(([key, replacement]) => ({ key, replacement }));
}

/** UDC with every key filled: no extra types when the section is missing. */
export function normalizeUdcConfig(raw: unknown): UdcConfig {
    const udc = objectOrEmpty(raw);
    return {
        TYPES: textList(udc.TYPES, []).map(type => type.trim()).filter(type => /^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(type)),
        CACHE_SECONDS: nonNegativeNumber(udc.CACHE_SECONDS, 300),
    };
}

/** A plain object (not an array, not null), or an empty one. */
function objectOrEmpty(value: unknown): Record<string, any> {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {};
}

/** A whole percent of 1 to 100 (anything else is the default, 90). */
export function pausePercent(value: unknown, fallback: number = 90): number {
    const percent = Number(value);
    return Number.isInteger(percent) && percent >= 1 && percent <= 100 ? percent : fallback;
}

/**
 * The AI section with every key filled (safe defaults: disabled, local Ollama, no keys).
 * The profiles and providers are kept as written; tenshi/ai/AIConfig.ts resolves them per call.
 */
export function normalizeAIConfig(raw: unknown): AIConfig {
    const ai = objectOrEmpty(raw);
    const usage = objectOrEmpty(ai.USAGE);
    const rateLimit = objectOrEmpty(ai.RATE_LIMIT);
    const limits = objectOrEmpty(ai.LIMITS);
    const chat = objectOrEmpty(ai.CHAT);
    const feedback = objectOrEmpty(ai.FEEDBACK);
    const instructions = objectOrEmpty(ai.INSTRUCTIONS);
    const tasks = objectOrEmpty(ai.TASKS);
    const agents = objectOrEmpty(ai.AGENTS);
    const rag = objectOrEmpty(ai.RAG);
    const temperature = Number(ai.TEMPERATURE);

    return {
        PROVIDER: String(ai.PROVIDER ?? "ollama").trim().toLowerCase() || "ollama",
        MODEL: String(ai.MODEL ?? "qwen2.5:7b-instruct"),
        EMBEDDING_MODEL: String(ai.EMBEDDING_MODEL ?? ""),
        TEMPERATURE: Number.isFinite(temperature) && temperature >= 0 ? temperature : 0.2,
        MAX_TOKENS: positiveNumber(ai.MAX_TOKENS, 1024),
        CONTEXT_TOKENS: Math.floor(positiveNumber(ai.CONTEXT_TOKENS, 8192)),
        PROFILES: objectOrEmpty(ai.PROFILES),
        PROVIDERS: objectOrEmpty(ai.PROVIDERS),
        FALLBACK_PROFILE: String(ai.FALLBACK_PROFILE ?? ""),
        TIERS: aiTiers(ai.TIERS),
        TIMEOUT_MS: positiveNumber(ai.TIMEOUT_MS, 60000),
        MAX_RETRIES: nonNegativeNumber(ai.MAX_RETRIES, 2),
        RETRY_BASE_DELAY_MS: positiveNumber(ai.RETRY_BASE_DELAY_MS, 500),
        MAX_CONCURRENCY: positiveNumber(ai.MAX_CONCURRENCY, 4),
        PRICES: objectOrEmpty(ai.PRICES),
        USAGE: {
            PERSIST: flag(usage.PERSIST, true),
            // A value that is not one of AI_USAGE_VISIBILITIES is kept: aiConfigProblems refuses it (a typo never shows the models)
            CUSTOMERS_SEE: usage.CUSTOMERS_SEE === undefined ? "tiers" : String(usage.CUSTOMERS_SEE) as AIUsageVisibility,
        },
        RATE_LIMIT: {
            ENABLED: flag(rateLimit.ENABLED, true),
            MAX_REQUESTS: positiveNumber(rateLimit.MAX_REQUESTS, 30),
            WINDOW_SECONDS: positiveNumber(rateLimit.WINDOW_SECONDS, 60),
        },
        LIMITS: {
            MAX_INPUT_CHARS: positiveNumber(limits.MAX_INPUT_CHARS, 8000),
            MAX_DOCUMENT_CHARS: positiveNumber(limits.MAX_DOCUMENT_CHARS, 200000),
            MAX_EMBED_TEXTS: positiveNumber(limits.MAX_EMBED_TEXTS, 64),
            MAX_OUTPUT_TOKENS: Math.floor(positiveNumber(limits.MAX_OUTPUT_TOKENS, 4096)),
            MAX_MESSAGES: Math.floor(positiveNumber(limits.MAX_MESSAGES, 200)),
        },
        CHAT: {
            MAX_ATTACHMENTS: Math.floor(nonNegativeNumber(chat.MAX_ATTACHMENTS, 5)),
            ON_LEAVE: String(chat.ON_LEAVE ?? "finish").trim().toLowerCase() === "stop" ? "stop" : "finish",
            // A value it does not know is kept: aiConfigProblems refuses it
            PICKER: String(chat.PICKER ?? "tiers").trim().toLowerCase() as AIChatPicker,
            CONTEXT: chatContext(chat.CONTEXT),
        },
        FEEDBACK: {
            REASONS: feedbackReasons(feedback.REASONS),
            MAX_COMMENT_CHARS: Math.floor(positiveNumber(feedback.MAX_COMMENT_CHARS, 1000)),
        },
        INSTRUCTIONS: {
            SPACE_MAX_CHARS: Math.floor(positiveNumber(instructions.SPACE_MAX_CHARS, 4000)),
            PERSON_MAX_CHARS: Math.floor(positiveNumber(instructions.PERSON_MAX_CHARS, 1500)),
        },
        MEMORY: memoryConfig(ai.MEMORY),
        TASKS: {
            SAMPLES: Array.isArray(tasks.SAMPLES) ? uniqueTexts(tasks.SAMPLES, 50) : ["team-summary", "invite-person", "write-email", "ask-files"],
            MAX_PERSON: Math.floor(positiveNumber(tasks.MAX_PERSON, 50)),
            MAX_COMPANY: Math.floor(positiveNumber(tasks.MAX_COMPANY, 100)),
        },
        AGENTS: {
            MAX_ROUNDS: positiveNumber(agents.MAX_ROUNDS, 3),
            MAX_TOOL_STEPS: positiveNumber(agents.MAX_TOOL_STEPS, 5),
            STUCK_MINUTES: positiveNumber(agents.STUCK_MINUTES, 30),
            EVENTS_POLL_MS: Math.max(50, positiveNumber(agents.EVENTS_POLL_MS, 500)),
            EVENTS_MAX_SECONDS: positiveNumber(agents.EVENTS_MAX_SECONDS, 300),
            DEFAULT_MAX_CREDITS: agents.DEFAULT_MAX_CREDITS === 0 ? 0 : Math.floor(positiveNumber(agents.DEFAULT_MAX_CREDITS, 50)),
            MAX_CREDITS: Math.floor(positiveNumber(agents.MAX_CREDITS, 100000)),
            SAMPLES: Array.isArray(agents.SAMPLES) ? uniqueTexts(agents.SAMPLES, 20) : ["app-task", "meeting-summary"],
            PROFILE: String(agents.PROFILE ?? "").trim(),
            MAX_TOOLS: Math.floor(positiveNumber(agents.MAX_TOOLS, 40)),
            EXAM: examConfig(agents.EXAM),
        },
        CREDITS: { PAUSE_AT_PERCENT: pausePercent(objectOrEmpty(ai.CREDITS).PAUSE_AT_PERCENT) },
        MARGIN: normalizeMarginConfig(ai.MARGIN),
        RAG: {
            CHUNK_SIZE: positiveNumber(rag.CHUNK_SIZE, 800),
            CHUNK_OVERLAP: nonNegativeNumber(rag.CHUNK_OVERLAP, 100),
            TOP_K: Math.floor(positiveNumber(rag.TOP_K, 4)),
            RRF_K: positiveNumber(rag.RRF_K, 60),
            REQUIRE_CITATIONS: flag(rag.REQUIRE_CITATIONS, true),
            MIN_SIMILARITY: similarity(rag.MIN_SIMILARITY, 0.35),
        },
        KNOWLEDGE: knowledgeConfig(ai.KNOWLEDGE),
        WEB: webConfig(ai.WEB),
        RULES: rulesConfig(ai.RULES),
        PROMPTS: normalizePromptsConfig(ai.PROMPTS),
        EVALS: normalizeEvalsConfig(ai.EVALS),
        GUARDRAILS: normalizeGuardrailsConfig(ai.GUARDRAILS),
        FEATURES: normalizeAIFeatures(ai.FEATURES),
        PLAN_FEATURES: planFeaturePieces(ai.PLAN_FEATURES),
        FREE_PLAN_PAID_MODELS: (AI_FREE_PLAN_PAID_MODELS as readonly string[]).includes(String(ai.FREE_PLAN_PAID_MODELS))
            ? String(ai.FREE_PLAN_PAID_MODELS) as AIConfig["FREE_PLAN_PAID_MODELS"] : "packs",
    };
}

/**
 * Phase 4: AI.MEMORY with every key filled: "explicit", 50 memories of at most 300 characters, 2,000 of them with each question (a mode it does
 * not know is kept: aiConfigProblems refuses it). A memory is at most 1,000 characters: the column holds no more.
 */
function memoryConfig(raw: unknown): AIMemoryConfig {
    const memory = objectOrEmpty(raw);
    return {
        MODE: (memory.MODE === undefined ? "explicit" : String(memory.MODE).trim().toLowerCase()) as AIMemoryMode,
        MAX_ITEMS: Math.floor(positiveNumber(memory.MAX_ITEMS, 50)),
        MAX_CHARS_PER_ITEM: Math.min(1000, Math.floor(positiveNumber(memory.MAX_CHARS_PER_ITEM, 300))),
        MAX_CHARS_IN_PROMPT: Math.floor(positiveNumber(memory.MAX_CHARS_IN_PROMPT, 2000)),
    };
}

/** A number between 0 and 1 (anything else is [fallback]). */
function similarity(value: unknown, fallback: number): number {
    const number = Number(value);
    return value !== undefined && value !== null && Number.isFinite(number) && number >= 0 && number <= 1 ? number : fallback;
}

/** 3.2.5: the least a model must do right in the part of the chat of its exam (AI.AGENTS.EXAM.CHAT.MIN_PERCENT). */
export const CHAT_EXAM_MIN_PERCENT = 95;

/** 3.1.23: AI.AGENTS.EXAM with every key filled (a choice it does not know is kept: aiConfigProblems refuses it). */
function examConfig(raw: unknown): AIAgentExamConfig {
    const exam = objectOrEmpty(raw);
    const choice = (value: unknown, fallback: string) => value === undefined ? fallback : String(value).trim().toLowerCase();
    const percent = Number(exam.MIN_PERCENT ?? 80);
    const chat = objectOrEmpty(exam.CHAT);
    const chatPercent = Number(chat.MIN_PERCENT ?? CHAT_EXAM_MIN_PERCENT);
    return {
        MODE: choice(exam.MODE, "required") as AIExamMode,
        MIN_PERCENT: Number.isFinite(percent) ? Math.min(100, Math.max(1, percent)) : 80,
        RUNS: Math.min(10, Math.floor(positiveNumber(exam.RUNS, 2))),
        AUTO: choice(exam.AUTO, "free") as AIExamAuto,
        CHAT: {
            MODE: choice(chat.MODE, "required") as AIExamMode,
            MIN_PERCENT: Number.isFinite(chatPercent) ? Math.min(100, Math.max(1, chatPercent)) : CHAT_EXAM_MIN_PERCENT,
        },
    };
}

/** 3.1.19: the defaults of the policy of what the AI may use: the files first (sources and general on), the web off; 3.1.23: the app on. */
const KNOWLEDGE_DEFAULTS: Record<"SOURCES" | "GENERAL" | "WEB" | "APP", AIKnowledgeRule> = {
    SOURCES: { MODE: "choice", DEFAULT: true },
    GENERAL: { MODE: "choice", DEFAULT: true },
    WEB: { MODE: "choice", DEFAULT: false },
    APP: { MODE: "choice", DEFAULT: true },
};

/** AI.KNOWLEDGE with every key filled (a mode it does not know is kept: aiConfigProblems refuses it). */
function knowledgeConfig(raw: unknown): AIConfig["KNOWLEDGE"] {
    const defaults = objectOrEmpty(objectOrEmpty(raw).DEFAULTS);
    const rule = (key: "SOURCES" | "GENERAL" | "WEB" | "APP"): AIKnowledgeRule => {
        const written = objectOrEmpty(defaults[key]);
        return {
            MODE: written.MODE === undefined ? KNOWLEDGE_DEFAULTS[key].MODE : String(written.MODE).trim().toLowerCase() as AIKnowledgeMode,
            DEFAULT: written.DEFAULT === undefined ? KNOWLEDGE_DEFAULTS[key].DEFAULT : written.DEFAULT === true,
        };
    };
    const level = objectOrEmpty(defaults.APP).LEVEL;
    const app = { ...rule("APP"), LEVEL: (level === undefined ? "approve" : String(level).trim().toLowerCase()) as AIAppLevel };
    return { DEFAULTS: { SOURCES: rule("SOURCES"), GENERAL: rule("GENERAL"), WEB: rule("WEB"), APP: app } };
}

/** A list of short texts: trimmed, without empty ones nor repeats (case aside), at most [max]. */
function uniqueTexts(raw: unknown, max: number): string[] {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const item of Array.isArray(raw) ? raw : []) {
        const text = String(item ?? "").trim();
        if (text === "" || seen.has(text.toLowerCase())) continue;
        seen.add(text.toLowerCase());
        list.push(text);
    }
    return list.slice(0, max);
}

/**
 * 3.1.21: AI.RULES with every key filled: the defaults speak well of the company and make no promises, the rest is empty and
 * the check is on with the profile of the chat (a value of HARMFUL it does not know is kept: aiConfigProblems refuses it).
 */
function rulesConfig(raw: unknown): AIRulesConfig {
    const rules = objectOrEmpty(raw);
    const defaults = objectOrEmpty(rules.DEFAULTS);
    const check = objectOrEmpty(rules.CHECK);
    return {
        DEFAULTS: {
            BUSINESS: String(defaults.BUSINESS ?? "").trim(),
            ONLY_WORK: flag(defaults.ONLY_WORK, true),
            COMPETITORS: uniqueTexts(defaults.COMPETITORS, 100),
            SPEAK_WELL: flag(defaults.SPEAK_WELL, true),
            FORBIDDEN_TOPICS: (Array.isArray(defaults.FORBIDDEN_TOPICS) ? defaults.FORBIDDEN_TOPICS : [])
                .map((topic: unknown) => ({ NAME: String(objectOrEmpty(topic).NAME ?? "").trim(), EXAMPLE: String(objectOrEmpty(topic).EXAMPLE ?? "").trim() }))
                .filter((topic: AIForbiddenTopic) => topic.NAME !== "").slice(0, 50),
            BLOCKED_WORDS: uniqueTexts(defaults.BLOCKED_WORDS, 200),
            NO_PROMISES: flag(defaults.NO_PROMISES, true),
            HARMFUL: String(defaults.HARMFUL ?? "standard").trim().toLowerCase() as AIRulesHarmful,
            MESSAGE: String(defaults.MESSAGE ?? "").trim(),
        },
        CHECK: {
            ENABLED: flag(check.ENABLED, true),
            PROFILE: String(check.PROFILE ?? "").trim(),
            SAFETY_PROFILE: String(check.SAFETY_PROFILE ?? "").trim(),
            FREE_PER_DAY: Math.floor(nonNegativeNumber(check.FREE_PER_DAY, 200)),
        },
    };
}

/** AI.WEB with every key filled: no provider by default (a name it does not know is kept: aiConfigProblems refuses it). */
function webConfig(raw: unknown): AIWebConfig {
    const web = objectOrEmpty(raw);
    return {
        PROVIDER: String(web.PROVIDER ?? "none").trim().toLowerCase() as AIWebConfig["PROVIDER"] || "none",
        PROFILE: String(web.PROFILE ?? "").trim(),
        USD_PER_SEARCH: nonNegativeNumber(web.USD_PER_SEARCH, 0.01),
        // One line of plain characters: it goes in a header
        CONTACT: String(web.CONTACT ?? "").replace(/[^\x21-\x7e]/g, "").slice(0, 200),
        BASE_URL: String(web.BASE_URL ?? "").trim().replace(/\/+$/, ""),
        RESULTS: Math.min(10, Math.floor(positiveNumber(web.RESULTS, 4))),
        TIMEOUT_MS: Math.floor(positiveNumber(web.TIMEOUT_MS, 8000)),
        MAX_QUERY_CHARS: Math.floor(positiveNumber(web.MAX_QUERY_CHARS, 300)),
        MAX_SNIPPET_CHARS: Math.floor(positiveNumber(web.MAX_SNIPPET_CHARS, 500)),
    };
}

/** AI.FEATURES with every piece: a piece not written is on, only false turns it off. */
function normalizeAIFeatures(raw: unknown): AIFeaturesConfig {
    const features = objectOrEmpty(raw);
    return Object.fromEntries(AI_FEATURE_PIECES.map(piece => [piece.toUpperCase(), features[piece.toUpperCase()] !== false])) as unknown as AIFeaturesConfig;
}

/** AI.PLAN_FEATURES: the known pieces only, without repeats (a name it does not know is left out: the config check says it). */
function planFeaturePieces(raw: unknown): AIConfig["PLAN_FEATURES"] {
    const names = Array.isArray(raw) ? raw.map(name => String(name).trim().toLowerCase()) : [];
    return AI_PLAN_FEATURE_PIECES.filter(piece => names.includes(piece));
}

/** AI.PROMPTS with every key filled (the prompt files of the application are in src/prompts). */
export function normalizePromptsConfig(raw: unknown): AIPromptsConfig {
    const prompts = objectOrEmpty(raw);
    return {
        SEED_DIRS: textList(prompts.SEED_DIRS, ["src/prompts"]),
        CACHE_SECONDS: nonNegativeNumber(prompts.CACHE_SECONDS, 30),
    };
}

/** AI.EVALS with every key filled (95 % intervals from 1000 bootstrap samples; 10 cases to conclude). */
export function normalizeEvalsConfig(raw: unknown): AIEvalsConfig {
    const evals = objectOrEmpty(raw);
    const confidence = Number(evals.CONFIDENCE);
    return {
        DIR: typeof evals.DIR === "string" && evals.DIR.trim() !== "" ? evals.DIR.trim() : "evals",
        MIN_CASES: Math.floor(positiveNumber(evals.MIN_CASES, 10)),
        BOOTSTRAP_SAMPLES: Math.floor(positiveNumber(evals.BOOTSTRAP_SAMPLES, 1000)),
        CONFIDENCE: Number.isFinite(confidence) && confidence > 0 && confidence < 1 ? confidence : 0.95,
        SEED: Math.floor(nonNegativeNumber(evals.SEED, 42)),
    };
}

/** AI.GUARDRAILS with every key filled: every guardrail on, the injections blocked, the PII kept. */
export function normalizeGuardrailsConfig(raw: unknown): AIGuardrailsConfig {
    const guardrails = objectOrEmpty(raw);
    const section = (name: string) => objectOrEmpty(guardrails[name]);
    const on = (name: string) => flag(section(name).ENABLED, true);
    const mode = (value: unknown): GuardrailMode => (String(value ?? "").toLowerCase() === "flag" ? "flag" : "block");
    return {
        ENABLED: flag(guardrails.ENABLED, true),
        PROMPT_INJECTION: { ENABLED: on("PROMPT_INJECTION"), MODE: mode(section("PROMPT_INJECTION").MODE) },
        UNTRUSTED_CONTENT: { ENABLED: on("UNTRUSTED_CONTENT"), AUTO_APPROVAL: flag(section("UNTRUSTED_CONTENT").AUTO_APPROVAL, false) },
        SENSITIVE_DATA: {
            ENABLED: on("SENSITIVE_DATA"),
            INPUT: flag(section("SENSITIVE_DATA").INPUT, true),
            OUTPUT: flag(section("SENSITIVE_DATA").OUTPUT, true),
            PII: flag(section("SENSITIVE_DATA").PII, false),
        },
        OUTPUT_HANDLING: {
            ENABLED: on("OUTPUT_HANDLING"),
            ALLOWED_LINK_HOSTS: textList(section("OUTPUT_HANDLING").ALLOWED_LINK_HOSTS, []).map(host => host.toLowerCase()),
        },
        TOOL_POLICY: {
            ENABLED: on("TOOL_POLICY"),
            MAX_CALLS_PER_TOOL: Math.floor(positiveNumber(section("TOOL_POLICY").MAX_CALLS_PER_TOOL, 5)),
            ASK_BEFORE_SENDING: flag(section("TOOL_POLICY").ASK_BEFORE_SENDING, true),
        },
        SYSTEM_PROMPT_LEAK: { ENABLED: on("SYSTEM_PROMPT_LEAK"), MIN_WORDS: Math.max(4, Math.floor(positiveNumber(section("SYSTEM_PROMPT_LEAK").MIN_WORDS, 12))) },
        CONSUMPTION: { ENABLED: on("CONSUMPTION") },
    };
}

/** The providers of EMBEDDINGS.PROVIDER. */
export const EMBEDDING_PROVIDERS = ["local", "ai", "fake"] as const;

/** The model of the local provider recommended by default (see EmbeddingsConfig and LocalModelFiles.ts). */
export const DEFAULT_LOCAL_EMBEDDING_MODEL = "Qdrant/paraphrase-multilingual-MiniLM-L12-v2-onnx-Q";

/**
 * EMBEDDINGS with every key filled: the local provider with the recommended multilingual model
 * (384 dimensions). An unknown PROVIDER is kept as written: the rules of the modules refuse it with a
 * clear message (see tenshi/embeddings/EmbeddingsSettings.ts) instead of running another provider.
 */
export function normalizeEmbeddingsConfig(raw: unknown): EmbeddingsConfig {
    const embeddings = objectOrEmpty(raw);
    const local = objectOrEmpty(embeddings.LOCAL);
    const text = (value: unknown, fallback: string) => (typeof value === "string" ? value.trim() : fallback);
    const provider = text(embeddings.PROVIDER, "local").toLowerCase() || "local";
    return {
        PROVIDER: provider as EmbeddingsConfig["PROVIDER"],
        BATCH_SIZE: Math.max(1, Math.floor(positiveNumber(embeddings.BATCH_SIZE, 32))),
        LOCAL: {
            MODEL: text(local.MODEL, "") || DEFAULT_LOCAL_EMBEDDING_MODEL,
            PATH: text(local.PATH, "") || "models/paraphrase-multilingual-MiniLM-L12-v2-onnx-Q",
            MODEL_FILE: text(local.MODEL_FILE, "") || "model_optimized.onnx",
            DIMENSIONS: Math.floor(positiveNumber(local.DIMENSIONS, 384)),
            MAX_TOKENS: Math.floor(positiveNumber(local.MAX_TOKENS, 128)),
            QUERY_PREFIX: typeof local.QUERY_PREFIX === "string" ? local.QUERY_PREFIX : "",
            DOCUMENT_PREFIX: typeof local.DOCUMENT_PREFIX === "string" ? local.DOCUMENT_PREFIX : "",
            THREADS: Math.floor(nonNegativeNumber(local.THREADS, 0)),
        },
        AI_PROFILE: text(embeddings.AI_PROFILE, "") || "embeddings",
        FAKE_DIMENSIONS: Math.floor(positiveNumber(embeddings.FAKE_DIMENSIONS, 384)),
    };
}

/** A pair of thresholds between 0 and 1 with COVERS >= PARTIAL (anything else is [fallback]). */
function matcherThresholds(raw: unknown, fallback: MatcherThresholds): MatcherThresholds {
    const value = objectOrEmpty(raw);
    const covers = Number(value.COVERS);
    const partial = Number(value.PARTIAL);
    const valid = (number: number) => Number.isFinite(number) && number >= 0 && number <= 1;
    return valid(covers) && valid(partial) && covers >= partial ? { COVERS: covers, PARTIAL: partial } : { ...fallback };
}

/** The thresholds used when MATCHER says nothing (calibrate them with labelled examples of the application). */
export const DEFAULT_MATCHER_THRESHOLDS = Object.freeze({
    EMBEDDINGS: Object.freeze({ COVERS: 0.75, PARTIAL: 0.5 }),
    KEYWORDS: Object.freeze({ COVERS: 0.8, PARTIAL: 0.4 }),
});

/** 3.1.18: AI.CHAT.CONTEXT with its defaults; SUMMARY_AT stays between 50 and 95, KEEP_MESSAGES at least 2. */
function chatContext(raw: unknown): AIChatContextConfig {
    const context = objectOrEmpty(raw);
    const at = Math.floor(positiveNumber(context.SUMMARY_AT, 80));
    return {
        AUTO_SUMMARY: flag(context.AUTO_SUMMARY, true),
        SUMMARY_AT: Math.min(95, Math.max(50, at)),
        KEEP_MESSAGES: Math.max(2, Math.floor(nonNegativeNumber(context.KEEP_MESSAGES, 4))),
        SUMMARY_MAX_TOKENS: Math.floor(positiveNumber(context.SUMMARY_MAX_TOKENS, 600)),
    };
}

/** AI.TIERS with both levels as lists of profile names, without repeats (standard: the profile "default" when it is missing). */
function aiTiers(raw: unknown): AITiersConfig {
    const tiers = objectOrEmpty(raw);
    const names = (value: unknown): string[] => Array.isArray(value) ? [...new Set(value.map(item => String(item ?? "").trim()).filter(Boolean))] : [];
    const standard = names(tiers.standard);
    return { standard: standard.length > 0 ? standard : ["default"], advanced: names(tiers.advanced) };
}

/** MATCHER with every profile filled (there is always a "default" one). */
export function normalizeMatcherConfig(raw: unknown): MatcherConfig {
    const profiles: MatcherConfig["PROFILES"] = {};
    const written = objectOrEmpty(objectOrEmpty(raw).PROFILES);
    for (const name of [...new Set(["default", ...Object.keys(written)])]) {
        const profile = objectOrEmpty(written[name]);
        profiles[name] = {
            EMBEDDINGS: matcherThresholds(profile.EMBEDDINGS, DEFAULT_MATCHER_THRESHOLDS.EMBEDDINGS),
            KEYWORDS: matcherThresholds(profile.KEYWORDS, DEFAULT_MATCHER_THRESHOLDS.KEYWORDS),
        };
    }
    return { PROFILES: profiles };
}

/**
 * Routes of the login flows that work without a JWT: the social login (the browser arrives without
 * one) and the second step of a login with 2FA (the user has no tokens yet). Each one checks its own
 * single-use value instead (state, exchange code, challenge).
 */
export const SECURITY_ROUTES_WITHOUT_JWT: ReadonlyArray<string> = Object.freeze([
    "/auth/oauth/:provider/start",
    "/auth/oauth/:provider/callback",
    "/auth/oauth/exchange",
    "/auth/2fa/verify",
    "/auth/2fa/enroll",
    "/auth/2fa/enroll/confirm",
    // The password policy is public (the sign-up form shows it before the user types): the API key still applies
    "/auth/password-policy",
    // A new confirmation email for an account that has none yet (the user cannot log in to ask)
    "/auth/resend_confirmation",
    // What the backend offers, before any sign-in (the API key still applies)
    "/app/capabilities",
    // 2.1l.1: the branding of a white label company for its sign-in page (the API key still applies), and its logo as an image
    "/organization/branding/public",
    "/organization/branding/logo_file/:file",
    // 2.1q: the brand of a company by its custom domain, and whether that domain may get an HTTPS certificate (the API key still applies)
    "/public/branding/by-domain",
    "/public/tls/allowed",
    // What an invitation says before signing in: the token of its link is the proof (the API key still applies)
    "/public/invitation",
    // The link of the email of a change of email (POST /me/email): the token of the link is the proof
    "/me/email/confirm/:token",
    // The links of the emails of news (unsubscribe in one click, RFC 8058; the signed token is the proof) and the
    // webhooks of the email provider (the signature of the provider is the proof)
    "/email/unsubscribe/:token", "/email/resubscribe/:token", "/email/webhooks/:provider",
]);

/** The social login pages are opened by the browser (a link, the provider's redirect): no x-api-key. */
export const SECURITY_ROUTES_WITHOUT_API_KEY: ReadonlyArray<string> = Object.freeze([
    "/auth/oauth/:provider/start",
    "/auth/oauth/:provider/callback",
    // 2.1l.1: an <img> sends no API key: the logo of a company is a public file
    "/organization/branding/logo_file/:file",
    // A link of an email is opened by a browser, which has no API key
    "/me/email/confirm/:token",
    "/email/unsubscribe/:token", "/email/resubscribe/:token", "/email/webhooks/:provider",
]);

function addMissingEntries(list: string[], entries: ReadonlyArray<string>): void {
    for (const entry of entries) {
        if (!list.includes(entry)) list.push(entry);
    }
}

/** A list of texts (a JSON array, or one text with commas from an environment variable). */
/** 3.1.10: the reasons of a "not useful" when AI.FEEDBACK.REASONS does not say them. */
export const DEFAULT_FEEDBACK_REASONS: ReadonlyArray<string> = ["incorrect", "incomplete", "ignored_instructions", "wrong_sources", "too_long", "unsafe", "other"];

/**
 * AI.FEEDBACK.REASONS: keys of lowercase letters, digits and "_" (at most 30, starting with a letter), without repeats.
 * A key that is not one is left out; none left, the default list.
 */
function feedbackReasons(value: unknown): string[] {
    const reasons = [...new Set(textList(value, DEFAULT_FEEDBACK_REASONS).map(reason => reason.toLowerCase()))]
        .filter(reason => /^[a-z][a-z0-9_]{0,29}$/.test(reason));
    return reasons.length > 0 ? reasons : [...DEFAULT_FEEDBACK_REASONS];
}

function textList(value: unknown, fallback: ReadonlyArray<string>): string[] {
    if (Array.isArray(value)) return value.map(item => String(item).trim()).filter(item => item !== "");
    if (typeof value === "string") return value.split(",").map(item => item.trim()).filter(item => item !== "");
    return [...fallback];
}

function routeLimit(raw: unknown, maxRequests: number, windowSeconds: number): RouteLimitConfig {
    const limit = objectOrEmpty(raw);
    return {
        ENABLED: flag(limit.ENABLED, true),
        MAX_REQUESTS: positiveNumber(limit.MAX_REQUESTS, maxRequests),
        WINDOW_SECONDS: positiveNumber(limit.WINDOW_SECONDS, windowSeconds),
    };
}

/** OAUTH with every key filled: disabled and without providers by default. */
export function normalizeOAuthConfig(raw: unknown): OAuthConfig {
    const oauth = objectOrEmpty(raw);
    const providers: Record<string, OAuthProviderConfig> = {};
    for (const [name, value] of Object.entries(objectOrEmpty(oauth.PROVIDERS))) {
        const provider = objectOrEmpty(value);
        providers[name] = {
            ...provider,
            ENABLED: flag(provider.ENABLED, false),
            CLIENT_ID: String(provider.CLIENT_ID ?? ""),
            CLIENT_SECRET: String(provider.CLIENT_SECRET ?? ""),
            REDIRECT_URI: String(provider.REDIRECT_URI ?? ""),
            SCOPES: textList(provider.SCOPES, []),
            PKCE: flag(provider.PKCE, true),
        } as OAuthProviderConfig;
    }
    return {
        FRONTEND_REDIRECT_URL: String(oauth.FRONTEND_REDIRECT_URL ?? ""),
        DEFAULT_ROLE: String(oauth.DEFAULT_ROLE ?? ""),
        ALLOW_SIGNUP: flag(oauth.ALLOW_SIGNUP, true),
        STATE_TTL_SECONDS: positiveNumber(oauth.STATE_TTL_SECONDS, 600),
        EXCHANGE_CODE_TTL_SECONDS: positiveNumber(oauth.EXCHANGE_CODE_TTL_SECONDS, 60),
        TIMEOUT_MS: positiveNumber(oauth.TIMEOUT_MS, 10000),
        JWKS_CACHE_SECONDS: positiveNumber(oauth.JWKS_CACHE_SECONDS, 3600),
        RATE_LIMIT: routeLimit(oauth.RATE_LIMIT, 30, 60),
        PROVIDERS: providers,
    };
}

/** TWO_FACTOR with every key filled. Without ENCRYPTION_KEY the 2FA routes say what to set. */
export function normalizeTwoFactorConfig(raw: unknown): TwoFactorConfig {
    const twoFactor = objectOrEmpty(raw);
    return {
        ISSUER: String(twoFactor.ISSUER ?? ""),
        ENCRYPTION_KEY: String(twoFactor.ENCRYPTION_KEY ?? ""),
        CHALLENGE_TTL_SECONDS: positiveNumber(twoFactor.CHALLENGE_TTL_SECONDS, 300),
        MAX_ATTEMPTS: positiveNumber(twoFactor.MAX_ATTEMPTS, 5),
        REQUIRED_ROLES: textList(twoFactor.REQUIRED_ROLES, []),
        RECOVERY_CODES: Math.min(50, positiveNumber(twoFactor.RECOVERY_CODES, 10)),
        RATE_LIMIT: routeLimit(twoFactor.RATE_LIMIT, 10, 60),
    };
}

/**
 * The fields the audit and the entity events mask when AUDIT.MASK_FIELDS is missing (the matching
 * rules are in tenshi/utils/sensitiveFields.ts).
 */
export const DEFAULT_AUDIT_MASK_FIELDS: ReadonlyArray<string> = Object.freeze([
    "password", "token", "secret", "api_key", "apikey", "authorization", "code_hash", "cookie", "two_factor_*",
]);

/** AUDIT with every key filled: on, with the default masked fields, one year of retention. */
export function normalizeAuditConfig(raw: unknown): AuditConfig {
    const audit = objectOrEmpty(raw);
    return {
        ENABLED: flag(audit.ENABLED, true),
        MASK_FIELDS: textList(audit.MASK_FIELDS, DEFAULT_AUDIT_MASK_FIELDS),
        RETENTION_DAYS: nonNegativeNumber(audit.RETENTION_DAYS, 365),
        SECURITY_RETENTION_DAYS: nonNegativeNumber(audit.SECURITY_RETENTION_DAYS, 730),
    };
}

/** ROLES with every key filled: the roles of the database, "admin" and "client" as system roles. */
export function normalizeRolesConfig(raw: unknown): RolesConfig {
    const roles = objectOrEmpty(raw);
    const code = (value: unknown, fallback: string) => {
        const text = typeof value === "string" ? value.trim() : "";
        return text !== "" ? text.slice(0, 100) : fallback;
    };
    return {
        ADMIN_ROLE: code(roles.ADMIN_ROLE, "admin"),
        CLIENT_ROLE: code(roles.CLIENT_ROLE, "client"),
        CACHE_CHECK_SECONDS: nonNegativeNumber(roles.CACHE_CHECK_SECONDS, 1),
    };
}

/**
 * SERVER.API_KEYS: only the entries with a valid id, a 64 hex hash and a name stay (config check says which ones are wrong);
 * "enabled" is true unless it says false.
 */
export function normalizeApiKeys(raw: unknown): ApiKeyConfig[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const keys: ApiKeyConfig[] = [];
    for (const item of raw) {
        const entry = objectOrEmpty(item);
        const id = typeof entry.id === "string" ? entry.id.trim() : "";
        const hash = typeof entry.hash === "string" ? entry.hash.trim().toLowerCase() : "";
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id) || !/^[0-9a-f]{64}$/.test(hash) || seen.has(id)) continue;
        seen.add(id);
        keys.push({ id, name: typeof entry.name === "string" && entry.name.trim() !== "" ? entry.name.trim().slice(0, 100) : id, hash, enabled: flag(entry.enabled, true) });
    }
    return keys;
}

/** AUTH.SESSIONS with every key filled: no limit, and the oldest sessions close when there is one. */
export function normalizeAuthSessions(raw: unknown): AuthSessionsConfig {
    const sessions = objectOrEmpty(raw);
    const max = Number(sessions.MAX_PER_USER);
    return {
        MAX_PER_USER: Number.isFinite(max) && max > 0 ? Math.min(1000, Math.trunc(max)) : 0,
        ON_LIMIT: sessions.ON_LIMIT === "refuse_new" ? "refuse_new" : "close_oldest",
    };
}

/** AUTH with every key filled: the deprecated GET refresh route (1.x) is off unless turned on. */
export function normalizeAuthConfig(raw: unknown): AuthConfig {
    const auth = objectOrEmpty(raw);
    return {
        LEGACY_GET_REFRESH: flag(auth.LEGACY_GET_REFRESH, false),
        REQUIRE_EMAIL_CONFIRMATION: flag(auth.REQUIRE_EMAIL_CONFIRMATION, true),
        SESSIONS: normalizeAuthSessions(auth.SESSIONS),
        REGISTRATION_ENABLED: flag(auth.REGISTRATION_ENABLED, true),
        EMAIL_CHANGE_TTL_MINUTES: clampedWhole(auth.EMAIL_CHANGE_TTL_MINUTES, 60, [5, 1440]),
        RESEND_CONFIRMATION: {
            MAX_PER_EMAIL: clampedWhole(objectOrEmpty(auth.RESEND_CONFIRMATION).MAX_PER_EMAIL, 3, [1, 1000]),
            MAX_PER_IP: clampedWhole(objectOrEmpty(auth.RESEND_CONFIRMATION).MAX_PER_IP, 10, [1, 10000]),
            WINDOW_SECONDS: clampedWhole(objectOrEmpty(auth.RESEND_CONFIRMATION).WINDOW_SECONDS, 3600, [1, 86400]),
        },
        PASSWORD_POLICY: normalizePasswordPolicy(auth.PASSWORD_POLICY),
    };
}

/** The limits of AUTH.PASSWORD_POLICY (config check reports a value outside of them; the normalized value is clamped). */
export const PASSWORD_POLICY_LIMITS = Object.freeze({ MIN_LENGTH: [8, 64], MAX_LENGTH: [64, 1024] }) as { MIN_LENGTH: [number, number]; MAX_LENGTH: [number, number] };

function clampedWhole(value: unknown, fallback: number, [low, high]: [number, number]): number {
    const parsed = Number(value);
    if (value === undefined || value === null || value === "" || !Number.isFinite(parsed)) return fallback;
    return Math.min(high, Math.max(low, Math.trunc(parsed)));
}

/** AUTH.PASSWORD_POLICY with every key filled and the numbers kept inside their limits. */
export function normalizePasswordPolicy(raw: unknown): PasswordPolicyConfig {
    const policy = objectOrEmpty(raw);
    const file = typeof policy.BLOCKLIST_FILE === "string" && policy.BLOCKLIST_FILE.trim() !== "" ? policy.BLOCKLIST_FILE.trim() : null;
    return {
        MIN_LENGTH: clampedWhole(policy.MIN_LENGTH, 8, PASSWORD_POLICY_LIMITS.MIN_LENGTH),
        MAX_LENGTH: clampedWhole(policy.MAX_LENGTH, 128, PASSWORD_POLICY_LIMITS.MAX_LENGTH),
        REQUIRE_LOWERCASE: flag(policy.REQUIRE_LOWERCASE, true),
        REQUIRE_UPPERCASE: flag(policy.REQUIRE_UPPERCASE, true),
        REQUIRE_DIGIT: flag(policy.REQUIRE_DIGIT, true),
        REQUIRE_SYMBOL: flag(policy.REQUIRE_SYMBOL, true),
        BLOCK_PERSONAL_INFO: flag(policy.BLOCK_PERSONAL_INFO, true),
        BLOCKLIST_FILE: file,
    };
}

/** SESSIONS with every key filled: half a year of history, the activity written every 5 minutes at most. */
export function normalizeSessionsConfig(raw: unknown): SessionsConfig {
    const sessions = objectOrEmpty(raw);
    return {
        RETENTION_DAYS: nonNegativeNumber(sessions.RETENTION_DAYS, 180),
        ACTIVITY_WRITE_SECONDS: nonNegativeNumber(sessions.ACTIVITY_WRITE_SECONDS, 300),
    };
}

/**
 * TENANCY with every key filled. MODE keeps an unknown value as it was written (in lower case), so
 * the start refuses it with a clear message (tenancyProblems in tenshi/tenancy/Tenancy.ts) instead of
 * quietly running a typo like "mutli" as single.
 */
export function normalizeTenancyConfig(raw: unknown, roles: RolesConfig): TenancyConfig {
    const tenancy = objectOrEmpty(raw);
    const code = (value: unknown, fallback: string) => {
        const text = typeof value === "string" ? value.trim() : "";
        return text !== "" ? text.slice(0, 100) : fallback;
    };
    const mode = typeof tenancy.MODE === "string" && tenancy.MODE.trim() !== "" ? tenancy.MODE.trim().toLowerCase() : "single";
    return {
        MODE: mode as TenancyConfig["MODE"],
        OWNER_ROLE: code(tenancy.OWNER_ROLE, "org_owner"),
        MEMBER_ROLE: code(tenancy.MEMBER_ROLE, roles.CLIENT_ROLE),
        INVITATION_TTL_HOURS: Math.min(720, positiveNumber(tenancy.INVITATION_TTL_HOURS, 72)),
        INVITATION_MAX_RESENDS: Math.min(50, Math.floor(nonNegativeNumber(tenancy.INVITATION_MAX_RESENDS, 5))),
        USERS_CAN_CREATE_ORGANIZATIONS: flag(tenancy.USERS_CAN_CREATE_ORGANIZATIONS, true),
        MAX_OWNED_ORGANIZATIONS: Math.min(10_000, Math.floor(nonNegativeNumber(tenancy.MAX_OWNED_ORGANIZATIONS, 5))),
        SIGNUP_CREATES_ORGANIZATION: flag(tenancy.SIGNUP_CREATES_ORGANIZATION, false),
        SEATS: flag(tenancy.SEATS, true),
        ORG_CUSTOM_ROLES: flag(tenancy.ORG_CUSTOM_ROLES, false),
        MEMBERS_DIRECT_ADD: flag(tenancy.MEMBERS_DIRECT_ADD, false),
        SUPPORT_ACCESS: ["off", "read", "write"].includes(String(tenancy.SUPPORT_ACCESS)) ? tenancy.SUPPORT_ACCESS as TenancyConfig["SUPPORT_ACCESS"] : "read",
        SUPPORT_SESSION_MINUTES: Math.min(480, Math.max(5, Math.floor(positiveNumber(tenancy.SUPPORT_SESSION_MINUTES, 60)))),
        ORG_BRANDING: ["off", "basic", "white_label"].includes(String(tenancy.ORG_BRANDING)) ? tenancy.ORG_BRANDING as TenancyConfig["ORG_BRANDING"] : "off",
        CUSTOM_DOMAINS: flag(tenancy.CUSTOM_DOMAINS, false),
        // Kept as written (lower case, no final dot): the start refuses one that is not a host name (tenancyProblems)
        CUSTOM_DOMAIN_TARGET: typeof tenancy.CUSTOM_DOMAIN_TARGET === "string" ? tenancy.CUSTOM_DOMAIN_TARGET.trim().toLowerCase().replace(/\.$/, "") : "",
        SUB_ACCOUNTS: flag(tenancy.SUB_ACCOUNTS, false),
        // Like MODE, an unknown value stays as it was written (in lower case): the start refuses it (tenancyProblems) instead of
        // quietly choosing who pays for a typo
        SUB_ACCOUNT_BILLING: (typeof tenancy.SUB_ACCOUNT_BILLING === "string" && tenancy.SUB_ACCOUNT_BILLING.trim() !== ""
            ? tenancy.SUB_ACCOUNT_BILLING.trim().toLowerCase() : "parent") as TenancyConfig["SUB_ACCOUNT_BILLING"],
        SUB_ACCOUNT_CREDITS: (typeof tenancy.SUB_ACCOUNT_CREDITS === "string" && tenancy.SUB_ACCOUNT_CREDITS.trim() !== ""
            ? tenancy.SUB_ACCOUNT_CREDITS.trim().toLowerCase() : "shared") as TenancyConfig["SUB_ACCOUNT_CREDITS"],
        MAX_CLIENT_WORKSPACES: Math.min(10_000, Math.floor(nonNegativeNumber(tenancy.MAX_CLIENT_WORKSPACES, 25))),
        // Like SUB_ACCOUNT_BILLING, an unknown value stays as written (lower case) and the start refuses it (tenancyProblems)
        AGENCY_OWNER_ACCESS: (typeof tenancy.AGENCY_OWNER_ACCESS === "string" && tenancy.AGENCY_OWNER_ACCESS.trim() !== ""
            ? tenancy.AGENCY_OWNER_ACCESS.trim().toLowerCase() : "all") as TenancyConfig["AGENCY_OWNER_ACCESS"],
    };
}

/**
 * The list of PRIVACY.REQUIRED_CONSENTS as texts: an item that is not an object with a type and a version keeps empty texts (it is not
 * dropped: the check of the modules says what is wrong, see privacyProblems). An environment variable carries it as JSON.
 */
function requiredConsentList(value: unknown): Array<{ type: string; version: string }> {
    if (!Array.isArray(value)) return [];
    return value.map(item => {
        const entry = objectOrEmpty(item);
        const version = typeof entry.version === "string" || typeof entry.version === "number" ? String(entry.version).trim() : "";
        return { type: typeof entry.type === "string" ? entry.type.trim() : "", version };
    });
}

/** PRIVACY with every key filled. */
export function normalizePrivacyConfig(raw: unknown): PrivacyConfig {
    const privacy = objectOrEmpty(raw);
    return {
        CONSENT_TYPES: textList(privacy.CONSENT_TYPES, ["terms", "privacy", "marketing"]),
        REQUIRED_CONSENTS: requiredConsentList(privacy.REQUIRED_CONSENTS),
        REAUTH_MAX_AGE_SECONDS: positiveNumber(privacy.REAUTH_MAX_AGE_SECONDS, 300),
    };
}

/**
 * Public routes of billing: the plans are shown before a login; the webhooks of the payment
 * providers arrive without JWT nor API key (they prove who they are with their signature).
 */
export const BILLING_ROUTES_WITHOUT_JWT: ReadonlyArray<string> = Object.freeze([
    "/plans", "/payments/webhooks/:provider",
    // The checkout pages of the fake provider (a browser opens them; they answer 404 while the fake provider is off)
    "/payments/fake/checkout", "/payments/fake/checkout/embedded", "/payments/fake/checkout/3ds", "/payments/fake/checkout/:payment/:result",
]);
export const BILLING_ROUTES_WITHOUT_API_KEY: ReadonlyArray<string> = Object.freeze([
    "/payments/webhooks/:provider",
    "/payments/fake/checkout", "/payments/fake/checkout/embedded", "/payments/fake/checkout/3ds", "/payments/fake/checkout/:payment/:result",
]);

/** The download with a signed address is its own proof (an HMAC with an expiry): no JWT and no API key, so a browser or a player can open it. */
export const FILE_ROUTES_WITHOUT_JWT: ReadonlyArray<string> = Object.freeze(['/document/signed/:token']);
export const FILE_ROUTES_WITHOUT_API_KEY: ReadonlyArray<string> = FILE_ROUTES_WITHOUT_JWT;

/**
 * The document and the Swagger UI are public routes of the middleware; the module openapi decides
 * itself who may read them (open in development, off or protected with JWT, API key and permission in production).
 */
export const OPENAPI_ROUTES_WITHOUT_JWT: ReadonlyArray<string> = Object.freeze(["/openapi.json", "/docs", "/docs/*"]);
export const OPENAPI_ROUTES_WITHOUT_API_KEY: ReadonlyArray<string> = OPENAPI_ROUTES_WITHOUT_JWT;

/**
 * The endpoint of the MCP server is a protocol route: an MCP client sends its MCP token (not a JWT
 * nor the API key), and the module mcp checks it by itself (tenshi/mcp/server/McpTokens.ts).
 */
export const MCP_ROUTES_WITHOUT_JWT: ReadonlyArray<string> = Object.freeze(["/mcp"]);
export const MCP_ROUTES_WITHOUT_API_KEY: ReadonlyArray<string> = MCP_ROUTES_WITHOUT_JWT;

/** MCP.SERVER.PUBLIC_URL: an absolute http(s) address without a user, a password or a trailing "/"; anything else is "". */
function publicMcpUrl(value: unknown): string {
    const text = typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
    if (text === "") return "";
    try {
        const url = new URL(text);
        return (url.protocol === "https:" || url.protocol === "http:") && url.username === "" && url.password === "" ? text.slice(0, 2000) : "";
    } catch {
        return "";
    }
}

/** MCP with every key filled: tokens of 90 days, 60 requests a minute, external calls of 15 s at most. */
export function normalizeMcpConfig(raw: unknown): McpConfig {
    const mcp = objectOrEmpty(raw);
    const server = objectOrEmpty(mcp.SERVER);
    const client = objectOrEmpty(mcp.CLIENT);
    const rateLimit = objectOrEmpty(server.RATE_LIMIT);
    const block = client.BLOCK_PRIVATE_NETWORKS;
    return {
        ENCRYPTION_KEY: String(mcp.ENCRYPTION_KEY ?? ""),
        SERVER: {
            RATE_LIMIT: {
                ENABLED: flag(rateLimit.ENABLED, true),
                MAX_REQUESTS: positiveNumber(rateLimit.MAX_REQUESTS, 60),
                WINDOW_SECONDS: positiveNumber(rateLimit.WINDOW_SECONDS, 60),
            },
            TOKEN_DAYS: Math.min(3650, Math.floor(positiveNumber(server.TOKEN_DAYS, 90))),
            MAX_TOKENS_PER_USER: Math.floor(positiveNumber(server.MAX_TOKENS_PER_USER, 10)),
            TIMEOUT_MS: positiveNumber(server.TIMEOUT_MS, 120000),
            MAX_RESULT_CHARS: Math.floor(positiveNumber(server.MAX_RESULT_CHARS, 100000)),
            PUBLIC_URL: publicMcpUrl(server.PUBLIC_URL),
        },
        CLIENT: {
            TIMEOUT_MS: positiveNumber(client.TIMEOUT_MS, 15000),
            MAX_RESPONSE_BYTES: Math.floor(positiveNumber(client.MAX_RESPONSE_BYTES, 1_000_000)),
            MAX_RESULT_CHARS: Math.floor(positiveNumber(client.MAX_RESULT_CHARS, 8000)),
            BLOCK_PRIVATE_NETWORKS: block === undefined || block === null || block === "auto" ? "auto" : flag(block, true),
            ALLOWED_HOSTS: textList(client.ALLOWED_HOSTS, []).map(host => host.toLowerCase()),
        },
    };
}

/** SCHEDULES with every key filled. */
export function normalizeSchedulesConfig(raw: unknown): SchedulesConfig {
    const schedules = objectOrEmpty(raw);
    const rateLimit = objectOrEmpty(schedules.RATE_LIMIT);
    return {
        MAX_PERSON: Math.min(200, Math.floor(positiveNumber(schedules.MAX_PERSON, 20))),
        LATE_HOURS: positiveNumber(schedules.LATE_HOURS, 12),
        MAX_FAILURES: Math.max(1, Math.floor(positiveNumber(schedules.MAX_FAILURES, 3))),
        EMAIL_FILES: flag(schedules.EMAIL_FILES, true),
        HISTORY_DAYS: Math.floor(nonNegativeNumber(schedules.HISTORY_DAYS, 90)),
        RATE_LIMIT: {
            ENABLED: flag(rateLimit.ENABLED, true),
            MAX_REQUESTS: positiveNumber(rateLimit.MAX_REQUESTS, 10),
            WINDOW_SECONDS: positiveNumber(rateLimit.WINDOW_SECONDS, 60),
        },
    };
}

/**
 * The door of the chat for the customers of a company is public: a visitor has no account (no JWT) and the widget runs on the website of
 * the company (no API key). The module customer_chat checks by itself the public key of the company, its websites and the limits.
 */
export const CUSTOMER_CHAT_ROUTES_WITHOUT_JWT: ReadonlyArray<string> = Object.freeze(["/customer-chat/public/*"]);
export const CUSTOMER_CHAT_ROUTES_WITHOUT_API_KEY: ReadonlyArray<string> = CUSTOMER_CHAT_ROUTES_WITHOUT_JWT;

/** CUSTOMER_CHAT with every key filled: messages of 500 characters, 30 per conversation, 10 websites, 90 days. */
export function normalizeCustomerChatConfig(raw: unknown): CustomerChatConfig {
    const chat = objectOrEmpty(raw);
    const rateLimit = objectOrEmpty(chat.RATE_LIMIT);
    return {
        BY_PLAN: flag(chat.BY_PLAN, true),
        MAX_MESSAGE_CHARS: Math.min(4000, Math.max(50, Math.floor(positiveNumber(chat.MAX_MESSAGE_CHARS, 500)))),
        MAX_MESSAGES_PER_CONVERSATION: Math.min(200, Math.floor(positiveNumber(chat.MAX_MESSAGES_PER_CONVERSATION, 30))),
        MAX_ORIGINS: Math.min(50, Math.floor(positiveNumber(chat.MAX_ORIGINS, 10))),
        KEEP_DAYS: Math.floor(nonNegativeNumber(chat.KEEP_DAYS, 90)),
        RATE_LIMIT: {
            VISITOR: routeLimit(rateLimit.VISITOR, 10, 60),
            ADDRESS: routeLimit(rateLimit.ADDRESS, 30, 60),
        },
    };
}

/** The form of the landing page: who fills it has no account. It keeps the API key, because the server of the front end is who sends it. */
export const LEAD_ROUTES_WITHOUT_JWT: ReadonlyArray<string> = Object.freeze(["/leads"]);

/** LEADS with every key filled: the contacts stay a year, 5 forms per visitor every 10 minutes. */
export function normalizeLeadsConfig(raw: unknown): LeadsConfig {
    const leads = objectOrEmpty(raw);
    return {
        KEEP_DAYS: Math.floor(nonNegativeNumber(leads.KEEP_DAYS, 365)),
        RATE_LIMIT: routeLimit(leads.RATE_LIMIT, 5, 600),
    };
}

/** REPORTS with every key filled; a time zone that does not exist is the one of the plans (tenshi/reports/ReportSettings.ts). */
export function normalizeReportsConfig(raw: unknown): ReportsConfig {
    const reports = objectOrEmpty(raw);
    const rateLimit = objectOrEmpty(reports.RATE_LIMIT);
    const maxRows = Math.min(5000, Math.floor(positiveNumber(reports.MAX_ROWS, 1000)));
    const zone = String(reports.TIMEZONE ?? "").trim();
    return {
        TIMEZONE: zone !== "" && isTimeZone(zone) ? zone : "",
        MAX_ROWS: maxRows,
        MAX_EXPORT_ROWS: Math.max(maxRows, Math.min(100_000, Math.floor(positiveNumber(reports.MAX_EXPORT_ROWS, 10_000)))),
        TIMEOUT_MS: Math.min(60_000, Math.max(500, Math.floor(positiveNumber(reports.TIMEOUT_MS, 8000)))),
        MAX_WIDGETS: Math.min(50, Math.floor(positiveNumber(reports.MAX_WIDGETS, 20))),
        MAX_PERSON: Math.floor(positiveNumber(reports.MAX_PERSON, 30)),
        MAX_COMPANY: Math.floor(positiveNumber(reports.MAX_COMPANY, 50)),
        TEMPLATES: Array.isArray(reports.TEMPLATES) ? uniqueTexts(reports.TEMPLATES, 50) : ["team", "ai-usage", "platform"],
        RATE_LIMIT: {
            ENABLED: flag(rateLimit.ENABLED, true),
            MAX_REQUESTS: positiveNumber(rateLimit.MAX_REQUESTS, 120),
            WINDOW_SECONDS: positiveNumber(rateLimit.WINDOW_SECONDS, 60),
        },
    };
}

/** OPENAPI with every key filled: nothing is served in production. */
export function normalizeOpenApiConfig(raw: unknown): OpenApiConfig {
    const openapi = objectOrEmpty(raw);
    const text = (value: unknown, fallback: string) => (typeof value === "string" ? value.trim() : fallback);
    return {
        PRODUCTION: openapi.PRODUCTION === "protected" ? "protected" : "off",
        FILE: text(openapi.FILE, "") || "openapi.json",
        TITLE: text(openapi.TITLE, ""),
        VERSION: text(openapi.VERSION, "") || "1.0.0",
        DESCRIPTION: text(openapi.DESCRIPTION, ""),
    };
}

/** QUEUE with every key filled: the worker on, 2 jobs at a time, 5 attempts. */
export function normalizeQueueConfig(raw: unknown): QueueConfig {
    const queue = objectOrEmpty(raw);
    return {
        CONCURRENCY: Math.min(50, positiveNumber(queue.CONCURRENCY, 2)),
        POLL_INTERVAL_MS: Math.max(50, positiveNumber(queue.POLL_INTERVAL_MS, 1000)),
        LEASE_SECONDS: Math.max(5, positiveNumber(queue.LEASE_SECONDS, 60)),
        MAX_ATTEMPTS: positiveNumber(queue.MAX_ATTEMPTS, 5),
        BACKOFF_BASE_MS: positiveNumber(queue.BACKOFF_BASE_MS, 2000),
        BACKOFF_MAX_MS: positiveNumber(queue.BACKOFF_MAX_MS, 3_600_000),
        RETENTION_DAYS: nonNegativeNumber(queue.RETENTION_DAYS, 7),
        DEAD_RETENTION_DAYS: nonNegativeNumber(queue.DEAD_RETENTION_DAYS, 30),
    };
}

/** The events offered as webhooks when WEBHOOKS.EVENTS is missing. */
export const DEFAULT_WEBHOOK_EVENTS: ReadonlyArray<string> = Object.freeze([
    "payment.succeeded", "payment.failed", "payment.refunded",
    "subscription.activated", "subscription.renewed", "subscription.past_due", "subscription.canceled", "subscription.expired",
    // Phase 4: the team, the imports, the AI and the chat for the customers of a company
    "organization.member_added", "organization.member_removed", "organization.invitation_accepted",
    "import.finished", "import.failed",
    "ai_run.waiting_approval", "ai_run.finished", "schedule.finished", "schedule.failed",
    "customer_chat.message_left",
]);

/** WEBHOOKS with every key filled: off when the section is missing. */
export function normalizeWebhooksConfig(raw: unknown): WebhooksConfig {
    const webhooks = objectOrEmpty(raw);
    const block = webhooks.BLOCK_PRIVATE_NETWORKS;
    return {
        EVENTS: textList(webhooks.EVENTS, DEFAULT_WEBHOOK_EVENTS),
        ENCRYPTION_KEY: String(webhooks.ENCRYPTION_KEY ?? ""),
        TIMEOUT_MS: positiveNumber(webhooks.TIMEOUT_MS, 10000),
        MAX_ATTEMPTS: positiveNumber(webhooks.MAX_ATTEMPTS, 6),
        MAX_RESPONSE_BYTES: positiveNumber(webhooks.MAX_RESPONSE_BYTES, 2048),
        BLOCK_PRIVATE_NETWORKS: block === undefined || block === null || block === "auto" ? "auto" : flag(block, true),
        ALLOWED_HOSTS: textList(webhooks.ALLOWED_HOSTS, []).map(host => host.toLowerCase()),
        RETENTION_DAYS: nonNegativeNumber(webhooks.RETENTION_DAYS, 30),
        MAX_ENDPOINTS_PER_USER: positiveNumber(webhooks.MAX_ENDPOINTS_PER_USER, 10),
        MAX_ENDPOINTS_PER_ORGANIZATION: positiveNumber(webhooks.MAX_ENDPOINTS_PER_ORGANIZATION, 10),
        PAUSE_AFTER_FAILURES: nonNegativeNumber(webhooks.PAUSE_AFTER_FAILURES, 20),
        BY_PLAN: flag(webhooks.BY_PLAN, true),
    };
}

/** FEATURE_FLAGS with every flag filled (a flag written as true / false is ENABLED for everybody / nobody). */
export function normalizeFeatureFlags(raw: unknown): Record<string, FeatureFlagConfig> {
    const flags: Record<string, FeatureFlagConfig> = {};
    for (const [name, value] of Object.entries(objectOrEmpty(raw))) {
        const item = typeof value === "boolean" ? { ENABLED: value } : objectOrEmpty(value);
        const percentage = item.PERCENTAGE === undefined || item.PERCENTAGE === null || item.PERCENTAGE === "" ? null : Number(item.PERCENTAGE);
        flags[name] = {
            ENABLED: flag(item.ENABLED, false),
            ROLES: textList(item.ROLES, []),
            USERS: textList(item.USERS, []),
            PERCENTAGE: percentage === null || !Number.isFinite(percentage) ? null : Math.min(100, Math.max(0, percentage)),
            NAME: readProjectText(item.NAME),
            DESCRIPTION: readProjectText(item.DESCRIPTION),
        };
    }
    return flags;
}

/** PREFERENCES with every key filled. */
export function normalizePreferencesConfig(raw: unknown): PreferencesConfig {
    const preferences = objectOrEmpty(raw);
    const languages = textList(preferences.LANGUAGES, ["en", "es", "pt-BR", "zh-CN", "ja"]);
    const themes = textList(preferences.THEMES, ["system", "light", "dark"]);
    return {
        LANGUAGES: languages.length > 0 ? languages : ["en"],
        THEMES: themes.length > 0 ? themes : ["system"],
    };
}

/**
 * PLANS with every key filled (: the plans themselves live in the database, module billing;
 * an old PLANS.CATALOG is imported once at the start, see tenshi/billing/PlanSeeder.ts).
 */
export function normalizePlansConfig(raw: unknown): PlansConfig {
    const plans = objectOrEmpty(raw);
    const timeZone = String(plans.TIMEZONE ?? "UTC").trim() || "UTC";
    return {
        GRACE_DAYS: nonNegativeNumber(plans.GRACE_DAYS, 3),
        CACHE_CHECK_SECONDS: nonNegativeNumber(plans.CACHE_CHECK_SECONDS, 1),
        DOWNGRADE_AT_PERIOD_END: flag(plans.DOWNGRADE_AT_PERIOD_END, true),
        EXPIRY_NOTICE_DAYS: nonNegativeNumber(plans.EXPIRY_NOTICE_DAYS, 7),
        TIMEZONE: isTimeZone(timeZone) ? timeZone : "UTC",
        RETRY_DAYS: positiveNumberList(plans.RETRY_DAYS, [1, 2]),
        TRIAL_NOTICE_DAYS: nonNegativeNumber(plans.TRIAL_NOTICE_DAYS, 3),
        RENEWAL_NOTICE_DAYS: nonNegativeNumber(plans.RENEWAL_NOTICE_DAYS, 7),
        AUTO_RENEWAL_NOTICE_DAYS: nonNegativeNumber(plans.AUTO_RENEWAL_NOTICE_DAYS, 15),
        TRIAL_PER_OWNER_ACCOUNT: flag(plans.TRIAL_PER_OWNER_ACCOUNT, true),
        TRIAL_PAYMENT_METHOD: String(plans.TRIAL_PAYMENT_METHOD ?? "end").trim().toLowerCase() === "start" ? "start" : "end",
        INTENT_TTL_DAYS: Math.max(1, Math.floor(positiveNumber(plans.INTENT_TTL_DAYS, 7))),
        MAINTENANCE_INTERVAL_MINUTES: allowedIntervalMinutes(plans.MAINTENANCE_INTERVAL_MINUTES, 60),
        MIN_PRORATED_CHARGE: minorAmountsByCurrency(plans.MIN_PRORATED_CHARGE, DEFAULT_MIN_PRORATED_CHARGE),
    };
}

/** Amounts by currency: [fallback] with the valid entries of [value] on top (whole minor units, 0 or more; the code of the currency in capitals, or "DEFAULT"). */
function minorAmountsByCurrency(value: unknown, fallback: Readonly<Record<string, number>>): Record<string, number> {
    const amounts: Record<string, number> = { ...fallback };
    for (const [key, amount] of Object.entries(objectOrEmpty(value))) {
        const code = key.trim().toUpperCase();
        if (/^([A-Z]{3}|DEFAULT)$/.test(code)) amounts[code] = Math.floor(nonNegativeNumber(amount, amounts[code] ?? amounts.DEFAULT));
    }
    return amounts;
}

/** A list of positive numbers, without repeats and in order; [fallback] when it is not a list. */
function positiveNumberList(value: unknown, fallback: number[]): number[] {
    if (!Array.isArray(value)) return [...fallback];
    const numbers = value.map(Number).filter(number => Number.isFinite(number) && number > 0);
    return [...new Set(numbers)].sort((a, b) => a - b);
}

/** The methods of an HTTP cache rule that make sense: reads only. */
const HTTP_CACHE_METHODS = ["GET", "HEAD"];

/** One rule of CACHE.HTTP.RULES with every key filled; null when it has no usable PATH. */
function normalizeHttpCacheRule(raw: unknown): HttpCacheRule | null {
    const rule = objectOrEmpty(raw);
    const path = typeof rule.PATH === "string" ? rule.PATH.trim() : "";
    if (!path.startsWith("/")) return null;
    const methods = textList(rule.METHODS, HTTP_CACHE_METHODS).map(method => method.toUpperCase()).filter(method => HTTP_CACHE_METHODS.includes(method));
    return {
        PATH: path,
        METHODS: methods.length > 0 ? methods : HTTP_CACHE_METHODS,
        MAX_AGE_SECONDS: nonNegativeNumber(rule.MAX_AGE_SECONDS, 0),
        SCOPE: rule.SCOPE === "public" ? "public" : "private",
        ETAG: flag(rule.ETAG, true),
    };
}

/** CACHE with every key filled: the memory of each process, nothing else needed. */
export function normalizeCacheConfig(raw: unknown): CacheConfig {
    const cache = objectOrEmpty(raw);
    const prefix = typeof cache.PREFIX === "string" ? cache.PREFIX.trim() : "";
    const rules = Array.isArray(objectOrEmpty(cache.HTTP).RULES) ? objectOrEmpty(cache.HTTP).RULES as unknown[] : [];
    return {
        DRIVER: cache.DRIVER === "redis" ? "redis" : "memory",
        PREFIX: /^[A-Za-z0-9_.-]{1,40}$/.test(prefix) ? prefix : "tenshi",
        DEFAULT_TTL_SECONDS: nonNegativeNumber(cache.DEFAULT_TTL_SECONDS, 300),
        MAX_KEYS: Math.floor(nonNegativeNumber(cache.MAX_KEYS, 10000)),
        STAMP_CHECK_SECONDS: nonNegativeNumber(cache.STAMP_CHECK_SECONDS, 1),
        REDIS: { URL: String(objectOrEmpty(cache.REDIS).URL ?? "") },
        HTTP: { RULES: rules.map(normalizeHttpCacheRule).filter((rule): rule is HttpCacheRule => rule !== null) },
    };
}
/** The default notification types. */
export const DEFAULT_NOTIFICATION_TYPES: ReadonlyArray<string> = ["GENERAL", "SYSTEM", "SECURITY", "BILLING"];

/** A notification type: UPPER_CASE words joined by "_" (up to 40 characters, the size of the column). */
export const NOTIFICATION_TYPE_PATTERN = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;

/** What is wrong with NOTIFICATIONS.TYPES as written in the file (names only). Used by `config check`. */
export function notificationTypesProblems(raw: unknown): string[] {
    if (raw === undefined) return [];
    const section = objectOrEmpty(raw);
    const types = section.TYPES;
    if (types === undefined) return [];
    if (!Array.isArray(types) || types.length === 0) return ["NOTIFICATIONS.TYPES must be a list with at least one type"];
    const bad = types.filter(type => typeof type !== "string" || type.length > 40 || !NOTIFICATION_TYPE_PATTERN.test(type));
    return bad.length > 0 ? ["NOTIFICATIONS.TYPES has names that are not UPPER_CASE words joined by \"_\" (up to 40 characters)"] : [];
}

/** NOTIFICATIONS with every key filled: a list that is not valid falls back to the default one (`config check` reports it). */
export function normalizeNotificationsConfig(raw: unknown): NotificationsConfig {
    const section = objectOrEmpty(raw);
    const types = section.TYPES;
    const limit = objectOrEmpty(section.TEST_RATE_LIMIT);
    const valid =Array.isArray(types) && types.length > 0
        && types.every(type => typeof type === "string" && type.length <= 40 && NOTIFICATION_TYPE_PATTERN.test(type));
    return {
        TYPES: valid ? Array.from(new Set(types as string[])) : [...DEFAULT_NOTIFICATION_TYPES],
        TEST_RATE_LIMIT: {
            ENABLED: flag(limit.ENABLED, true),
            MAX_REQUESTS: Math.floor(positiveNumber(limit.MAX_REQUESTS, 5)),
            WINDOW_SECONDS: Math.floor(positiveNumber(limit.WINDOW_SECONDS, 60)),
        },
        WELCOME_ENABLED: flag(section.WELCOME_ENABLED, true),
        BILLING_UPDATES_ENABLED: flag(section.BILLING_UPDATES_ENABLED, true),
    };
}

/** UPLOADS with every key filled. */
export function normalizeUploadsConfig(raw: unknown): UploadsConfig {
    const uploads = objectOrEmpty(raw);
    return {
        CHUNK_SIZE_MB: positiveNumber(uploads.CHUNK_SIZE_MB, 8),
        RESUMABLE_THRESHOLD_MB: nonNegativeNumber(uploads.RESUMABLE_THRESHOLD_MB, 10),
        DEFAULT_MAX_FILE_MB: positiveNumber(uploads.DEFAULT_MAX_FILE_MB, 1024),
        EXPIRATION_HOURS: positiveNumber(uploads.EXPIRATION_HOURS, 24),
        SIGNED_URL_MINUTES: positiveNumber(uploads.SIGNED_URL_MINUTES, 15),
        SIGNING_SECRET: typeof uploads.SIGNING_SECRET === "string" ? uploads.SIGNING_SECRET : "",
        IMPORT_BATCH_SIZE: Math.max(1, Math.floor(positiveNumber(uploads.IMPORT_BATCH_SIZE, 500))),
        IMPORT_MAX_ERRORS: Math.floor(nonNegativeNumber(uploads.IMPORT_MAX_ERRORS, 500)),
        IMPORT_PREVIEW_ROWS: Math.max(1, Math.min(100_000, Math.floor(positiveNumber(uploads.IMPORT_PREVIEW_ROWS, 1000)))),
        EXTRACT_MAX_MB: positiveNumber(uploads.EXTRACT_MAX_MB, 50),
        EXTRACT_MAX_CHARS: Math.floor(positiveNumber(uploads.EXTRACT_MAX_CHARS, 2_000_000)),
    };
}
/**
 * AI.MARGIN with every key filled (30 %, 35 %, 90 days, no exchange rates). A number out of its range
 * is kept as it is so aiConfigProblems refuses it: a typo never lowers the margin without a word.
 */
export function normalizeMarginConfig(raw: unknown): AIMarginConfig {
    const margin = objectOrEmpty(raw);
    const numberOr = (value: unknown, fallback: number) => value === undefined || value === null || value === "" ? fallback : Number(value);
    const rates: Record<string, number> = {};
    for (const [currency, value] of Object.entries(objectOrEmpty(margin.USD_RATES))) {
        rates[currency.trim().toUpperCase()] = Number(value);
    }
    return {
        MIN_PERCENT: numberOr(margin.MIN_PERCENT, 30),
        PLAN_MAX_PERCENT: numberOr(margin.PLAN_MAX_PERCENT, 35),
        PRICE_REVIEW_DAYS: numberOr(margin.PRICE_REVIEW_DAYS, 90),
        USD_RATES: rates,
    };
}

/** CREDITS with every key filled (: the credits of a period expire at its end by default). */
export function normalizeCreditsConfig(raw: unknown): CreditsConfig {
    const credits = objectOrEmpty(raw);
    return {
        ROLLOVER: flag(credits.ROLLOVER, false),
        RESERVATION_MINUTES: positiveNumber(credits.RESERVATION_MINUTES, 15),
        EXPIRING_SOON_DAYS: nonNegativeNumber(credits.EXPIRING_SOON_DAYS, 7),
        PACK_EXPIRY_MONTHS: Math.min(120, Math.floor(nonNegativeNumber(credits.PACK_EXPIRY_MONTHS, 12))),
        EXPIRY_NOTICE_DAYS: Math.floor(nonNegativeNumber(credits.EXPIRY_NOTICE_DAYS, 30)),
        LOW_NOTICE_PERCENT: Math.min(99, Math.floor(nonNegativeNumber(credits.LOW_NOTICE_PERCENT, 80))),
        TRIAL_AI_BUDGET_USD: nonNegativeNumber(credits.TRIAL_AI_BUDGET_USD, 0),
        AUTO_TOP_UP: {
            ENABLED: flag(objectOrEmpty(credits.AUTO_TOP_UP).ENABLED, true),
            MAX_PER_MONTH: Math.max(1, Math.min(100, Math.floor(positiveNumber(objectOrEmpty(credits.AUTO_TOP_UP).MAX_PER_MONTH, 10)))),
        },
        OVERAGE: { ENABLED: flag(objectOrEmpty(credits.OVERAGE).ENABLED, false) },
        CAPS: { ENABLED: flag(objectOrEmpty(credits.CAPS).ENABLED, true) },
    };
}

/** Whether [name] is a time zone this Node.js knows ("UTC", "America/Costa_Rica"). */
export function isTimeZone(name: string): boolean {
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: name });
        return true;
    } catch {
        return false;
    }
}

/** PAYMENTS with every key filled: off and without providers when the section is missing. */
export function normalizePaymentsConfig(raw: unknown): PaymentsConfig {
    const payments = objectOrEmpty(raw);
    const providers: Record<string, PaymentProviderConfig> = {};
    for (const [name, value] of Object.entries(objectOrEmpty(payments.PROVIDERS))) {
        const provider = objectOrEmpty(value);
        providers[name.toUpperCase()] = { ...provider, ENABLED: flag(provider.ENABLED, false) };
        // PayPal: "manual" (default; the customer pays each period) or "automatic" (PayPal charges each period with its subscription)
        if (name.toUpperCase() === "PAYPAL") providers.PAYPAL.RENEWAL = String(provider.RENEWAL ?? "manual").trim().toLowerCase() === "automatic" ? "automatic" : "manual";
        // 2.1x Stripe: Apple Pay and Google Pay in the Payment Element (true unless it says false)
        if (name.toUpperCase() === "STRIPE") providers.STRIPE.WALLETS = flag(provider.WALLETS, true);
    }
    return {
        CURRENCY: String(payments.CURRENCY ?? "USD").trim().toUpperCase() || "USD",
        DEFAULT_PROVIDER: String(payments.DEFAULT_PROVIDER ?? "").trim().toLowerCase(),
        RETURN_URL: String(payments.RETURN_URL ?? ""),
        CANCEL_URL: String(payments.CANCEL_URL ?? ""),
        METHODS_RETURN_URL: String(payments.METHODS_RETURN_URL ?? ""),
        TIMEOUT_MS: positiveNumber(payments.TIMEOUT_MS, 15000),
        RECONCILE_AFTER_MINUTES: positiveNumber(payments.RECONCILE_AFTER_MINUTES, 30),
        PENDING_EXPIRE_HOURS: positiveNumber(payments.PENDING_EXPIRE_HOURS, 72),
        PROOF_MAX_MB: positiveNumber(payments.PROOF_MAX_MB, 5),
        ALLOW_TEST_MODE: flag(payments.ALLOW_TEST_MODE, false),
        WEBHOOK_RATE_LIMIT: routeLimit(payments.WEBHOOK_RATE_LIMIT, 120, 60),
        RECEIPTS: normalizeReceiptsConfig(payments.RECEIPTS),
        PROVIDERS: providers,
    };
}

/** PAYMENTS.RECEIPTS with every key filled. The prefix keeps letters, digits, "-" and "_" (a number never carries other characters). */
export function normalizeReceiptsConfig(raw: unknown): ReceiptsConfig {
    const receipts = objectOrEmpty(raw);
    const seller = objectOrEmpty(receipts.SELLER);
    const text = (value: unknown): string => String(value ?? "").trim();
    const prefix = text(receipts.PREFIX === undefined ? "R-" : receipts.PREFIX).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 10);
    const fonts: Record<string, string> = {};
    for (const [language, file] of Object.entries(objectOrEmpty(receipts.FONTS))) {
        if (text(file) !== "") fonts[language] = text(file);
    }
    return {
        EMAIL: flag(receipts.EMAIL, true),
        PREFIX: prefix,
        SELLER: {
            LEGAL_NAME: text(seller.LEGAL_NAME),
            TAX_ID: text(seller.TAX_ID),
            ADDRESS: text(seller.ADDRESS),
            EMAIL: text(seller.EMAIL),
            LOGO_PATH: text(seller.LOGO_PATH),
        },
        FONTS: fonts,
    };
}

/** true / false, also from the texts of environment variables ("true", "1", "yes", "on"). */
function flag(value: unknown, fallback: boolean): boolean {
    if (typeof value === "boolean") return value;
    if (typeof value === "string" && value.trim() !== "") return /^(1|true|yes|on)$/i.test(value.trim());
    if (typeof value === "number") return value !== 0;
    return fallback;
}

function positiveNumber(value: unknown, fallback: number): number {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function nonNegativeNumber(value: unknown, fallback: number): number {
    if (value === undefined || value === null || value === "") return fallback;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/** What a reload did, for the log: key names only, never values. */
export interface ConfigReloadResult {
    /** true when the new file was taken */
    applied: boolean;
    /** The dotted keys that changed ("MODULES.ai") */
    changed: string[];
    /** The changed keys that only take effect after a restart (RESTART_KEYS) */
    needRestart: string[];
    /** Why the file was not taken (null when it was, or when nothing changed) */
    problem: string | null;
}

/** A deep copy of a JSON value (the configuration only holds JSON). */
function jsonCopy<T>(value: T): T {
    return JSON.parse(JSON.stringify(value));
}

class ConfigManager {
    private static instance: ConfigManager | null = null;
    private config: AppConfig;
    private readonly configPath: string;
    private appliedOverrides: string[];
    /** The file as it was read (before the environment variables and the defaults): a reload compares with it */
    private fileContent: any;
    private watching = false;
    private watchListener: ((current: fs.Stats, previous: fs.Stats) => void) | null = null;

    /**
     * Private constructor to ensure a singleton instance of the ConfigManager class.
     * @param {string} configPath - The path to the configuration file.
     */
    private constructor(configPath: string) {
        this.configPath = configPath;
        const loaded = this.loadConfig(configPath);
        this.fileContent = jsonCopy(loaded);
        // The file of TENSHI_ENV_FILE and the .env next to the file (npm run tenshi init writes the secrets there); the tests never read
        // them (they take their database from TENSHI_ENV_FILE in test/support/testEnv.ts)
        if (process.env.NODE_ENV !== "test") {
            loadEnvironment(path.dirname(configPath));
        }
        this.appliedOverrides = applyEnvOverrides(loaded);
        this.config = normalizeConfig(loaded);
    }

    /**
     * Returns the configuration singleton.
     * The first call loads the file (see resolveConfigPath for the lookup order);
     * the path argument is optional and only used by that first call.
     */
    public static getInstance(configPath?: string): ConfigManager {
        if (!ConfigManager.instance) {
            ConfigManager.instance = new ConfigManager(resolveConfigPath(configPath));
        }
        return ConfigManager.instance;
    }

    /** Tests only: forget the loaded configuration so the next getInstance() reads it again. */
    public static resetInstance(): void {
        ConfigManager.instance = null;
    }

    /**
     * Load configuration from the specified file path.
     *
     * @param {string} configPath - The path to the configuration file.
     * @returns {AppConfig} - The loaded configuration.
     * @throws {Error} - If the configuration file is not found.
     */
    private loadConfig(configPath: string): any {
        // Check if the configuration file exists
        if (!fs.existsSync(configPath)) {
            // Throw an error if the configuration file is not found
            throw new Error(`Configuration file not found: ${configPath}`);
        }

        // Read the configuration file and parse the JSON data
        const configData = fs.readFileSync(configPath, 'utf-8');
        return JSON.parse(configData);
    }

    /**
     * Get the loaded configuration.
     *
     * @returns {AppConfig} The loaded configuration.
     */
    public getConfig(): AppConfig {
        // Return the loaded configuration
        return this.config;
    }

    /** The file the configuration was read from. */
    public getConfigPath(): string {
        return this.configPath;
    }

    /** Names of the environment variables that overrode values (never the values). */
    public getAppliedOverrides(): string[] {
        return [...this.appliedOverrides];
    }

    //*************************************** */
    //   Hot reload (SERVER.CONFIG_HOT_RELOAD)
    //*************************************** */

    /**
     * Reads the file in use again and, when it is acceptable, applies it inside the same objects
     * (see ConfigReload.ts), so every module sees the new values on its next read.
     *
     * The new file goes through the same steps as at start: the TENSHI_* and TENSHI__SECTION__KEY
     * environment variables are applied over it, the defaults are filled, and in production the
     * startup guard must accept it. When anything fails, the configuration in use stays and the
     * result says why (key names only, never values).
     *
     * When something changed, the event "config.changed" is published (tenshi/events): the
     * factories with a cache listen to it (see tenshi/config/ConfigReactions.ts).
     */
    public async reload(): Promise<ConfigReloadResult> {
        const refused = (problem: string): ConfigReloadResult => ({ applied: false, changed: [], needRestart: [], problem });

        let text: string;
        try {
            text = fs.readFileSync(this.configPath, 'utf-8');
        } catch (error: any) {
            return refused(`the file cannot be read (${error?.code ?? "error"})`);
        }

        const candidate = parseCandidate(text, this.fileContent ?? {});
        if (candidate.config === null) {
            return refused(candidate.problem);
        }

        let next: AppConfig;
        let overrides: string[];
        try {
            const working = jsonCopy(candidate.config);
            overrides = applyEnvOverrides(working);
            const missing = missingRequiredKey(working);
            if (missing !== null) {
                return refused(`${missing} is missing (in the file and in the environment)`);
            }
            next = normalizeConfig(working);
        } catch (error: any) {
            return refused(String(error?.message ?? error));
        }

        // In production the new file must pass the same guard as at start (loaded lazily: it reads this module)
        const { assertSafeProductionConfig } = require("tenshi/config/StartupGuard");
        try {
            assertSafeProductionConfig(next, this.configPath);
        } catch (error: any) {
            return refused(String(error?.message ?? error).replace(/\s*\n\s*/g, " "));
        }

        // The rules of the modules: a module that another enabled module needs cannot be turned off
        // (loaded lazily: the registry reads this module)
        const { moduleRegistry } = require("tenshi/modules/ModuleRegistry");
        const moduleProblems: string[] = moduleRegistry.problems(next);
        if (moduleProblems.length > 0) {
            return refused(moduleProblems.join("; "));
        }

        const changed = changedKeys(this.config, next);
        this.fileContent = jsonCopy(candidate.config);
        if (changed.length === 0) {
            return { applied: false, changed, needRestart: [], problem: null };
        }
        applyInPlace(this.config as any, next as any);
        this.appliedOverrides = overrides;

        // A module turned on that this process did not load at start needs a restart too
        const needRestart: string[] = [...new Set([...restartKeysOf(changed), ...moduleRegistry.restartNeeded(changed, next)])];
        // Loaded lazily: the event bus logs the errors of its subscribers with logsUtils, which reads this module
        const { eventBus } = require("tenshi/events/EventBus");
        await eventBus.publish("config.changed", { file: path.basename(this.configPath), changed, needRestart });
        return { applied: true, changed, needRestart, problem: null };
    }

    /**
     * Watches the file in use and reloads it a moment after the last save. It polls the file
     * (fs.watchFile, every [intervalMs]) instead of fs.watch: editors that save through a new file
     * and copies made with scp or a deploy tool are never missed. It never keeps the process alive.
     * In a PM2 cluster every process watches and reloads on its own.
     */
    public watchForChanges(log: (message: string) => void = (message) => console.log(`[config] ${message}`),
                           intervalMs: number = 2000): void {
        if (this.watching) return;
        this.watching = true;
        const file = path.basename(this.configPath);
        let timer: NodeJS.Timeout | null = null;

        this.watchListener = (current, previous) => {
            if (current.mtimeMs === previous.mtimeMs && current.size === previous.size) return;
            // Several writes of one save become one reload
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                timer = null;
                this.reload().then((result) => {
                    if (result.problem) {
                        log(`${file} was NOT applied, the configuration in use stays: ${result.problem}`);
                    } else if (result.applied) {
                        log(`${file} applied without a restart: ${result.changed.join(", ")}`);
                        if (result.needRestart.length > 0) {
                            log(`these keys take effect after a restart (pm2 reload): ${result.needRestart.join(", ")}`);
                        }
                    }
                }).catch((error) => log(`${file} could not be reloaded: ${String(error?.message ?? error)}`));
            }, 300);
            timer.unref?.();
        };
        fs.watchFile(this.configPath, { interval: Math.max(50, intervalMs), persistent: false }, this.watchListener);
    }

    /** Stops watching the file (graceful shutdown, tests). */
    public stopWatching(): void {
        if (this.watchListener) {
            fs.unwatchFile(this.configPath, this.watchListener);
        }
        this.watchListener = null;
        this.watching = false;
    }

    /** Whether the file is being watched. */
    public isWatching(): boolean {
        return this.watching;
    }
}

export default ConfigManager;
