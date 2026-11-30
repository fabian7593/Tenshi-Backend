# Design patterns in Tenshi

Each pattern below answers six questions: what it is, where it lives in Tenshi, why it is used, which alternative was discarded, a real code excerpt, and a small exercise. Paths are relative to the repository and were checked against the code.

## Contents

- [Adapter](#adapter)
- [Factory](#factory)
- [Strategy](#strategy)
- [Builder (RequestHandlerBuilder)](#builder-requesthandlerbuilder)
- [Singleton](#singleton)
- [Repository](#repository)
- [Unit of Work (transactions)](#unit-of-work-transactions)
- [Observer (EventBus)](#observer-eventbus)
- [State Machine (payments)](#state-machine-payments)
- [Chain of Responsibility (middlewares)](#chain-of-responsibility-middlewares)
- [Registry](#registry)
- [Outbox](#outbox)
- [Circuit Breaker](#circuit-breaker)
- [Summary table](#summary-table)

Related: [Architecture](ARCHITECTURE.md), [SOLID](SOLID.md), the [ADRs](adr/README.md).

---

## Adapter

**What.** A class that translates one vendor's API into an interface your code already knows.

**Where.** `tenshi/ai/providers/IAIProvider.ts` with `OpenAICompatibleProvider`, `OllamaProvider`, `AnthropicProvider`, `GeminiProvider`, `FakeProvider`; `tenshi/payments/providers/IPaymentProvider.ts` (Fake, Stripe, PayPal, Tilopay, Manual); `tenshi/persistance/DataBaseHelper/IDatabaseAdapter.ts` (MariaDB, MySQL, PostgreSQL, SQL Server); email transporters, file storage, OAuth providers.

**Why.** Business code asks "chat" or "refund" and never learns which vendor answers. Changing vendor is a configuration change, and tests use a fake that needs no network.

**Alternative discarded.** Calling each vendor's SDK or HTTP API directly from the services. It spreads vendor details everywhere and makes tests depend on real services.

```ts
// tenshi/ai/providers/IAIProvider.ts
export interface IAIProvider {
    /** "ollama", "openai", "groq", "anthropic", "gemini", "fake"... */
    readonly name: string;
    readonly capabilities: AICapabilities;
    chat(request: AIChatRequest): Promise<AIChatResult>;
    embed(request: AIEmbedRequest): Promise<AIEmbedResult>;
    /** Optional: the answer piece by piece in [onDelta], and the whole result at the end. */
    chatStream?(request: AIChatRequest, onDelta: (text: string) => void): Promise<AIChatResult>;
}
```

**Mini-exercise.** Run `npx jest test/unit/AIProviders.test.ts --coverage=false` and compare how `Anthropic adapter (Messages API)` and `Gemini adapter (generateContent)` map the same request to different vendor shapes.

## Factory

**What.** One place that chooses and creates the right implementation from configuration.

**Where.** `tenshi/payments/PaymentProviderFactory.ts`, `tenshi/ai/AIProviderFactory.ts`, `tenshi/persistance/DBPersistanceFactory.ts`, `tenshi/services/EmailServices/EmailTransporterFactory.ts`, `tenshi/oauth/OAuthProviderFactory.ts`.

**Why.** The caller says a name (`"stripe"`); the factory checks the configuration, builds the adapter and reuses it while its settings stay the same. A provider that is turned off or has no keys answers a clear error. `useProvider()` lets tests and applications replace one.

**Alternative discarded.** `new StripeProvider()` inside services (hard to test and to switch), or a plugin system with dynamic discovery (more moving parts than five known providers need).

```ts
// tenshi/payments/PaymentProviderFactory.ts
static create(resolved: ResolvedPaymentProvider, fetchImpl?: PaymentFetch): IPaymentProvider {
    const options = { timeoutMs: resolved.timeoutMs, fetchImpl };
    switch (resolved.name) {
        case "fake": return new FakeProvider(resolved.settings, options);
        case "stripe": return new StripeProvider(resolved.settings, options);
        case "paypal": return new PayPalProvider(resolved.settings, options);
        case "tilopay": return new TilopayProvider(resolved.settings, options);
        case "manual": return new ManualProvider(resolved.settings, options);
        default: throw new PaymentError("unknown_provider", `The payment provider "${resolved.name}" has no adapter`);
    }
}
```

**Mini-exercise.** In `test/unit/PaymentBasics.test.ts` read `a replacement (useProvider) is used, but a provider turned off still answers disabled`. Why must the configuration check come *before* the replacement?

## Strategy

**What.** Several interchangeable algorithms behind one interface; the caller picks one at run time.

**Where.** `tenshi/services/EmailServices/EmailService.ts` holds an `IEmailTransporter` (smtp, Brevo, Resend, log); AI profiles choose a provider per call (`getAIClient("fast")`); RAG search modes; the `ICacheStore` backend (memory or Redis).

**Why.** The way an email is sent can change while the server runs (hot reload) or by code, and the callers never change. It is the same shape as Adapter, but the point here is *swapping behaviour*, not hiding a vendor.

**Alternative discarded.** `if (provider === "smtp") ... else if ...` in the sender. Every new transporter would edit the same function.

```ts
// tenshi/services/EmailServices/EmailService.ts
/** Uses the application's own transporter (or a test double) from now on. */
public static useTransporter(transporter: IEmailTransporter): void {
    const service = EmailService.getInstance();
    service.transporter = transporter;
    service.custom = true;
}
```

**Mini-exercise.** In `test/unit/EmailTransporters.test.ts`, read `never sends by surprise: a provider without settings becomes the log transporter`. What is the safe default strategy and why?

## Builder (RequestHandlerBuilder)

**What.** A chain of small calls that assembles a complex object, most of whose parts are optional.

**Where.** `tenshi/generics/RequestHandler/RequestHandlerBuilder.ts`, used by every route (for example `tenshi/builtin/udc/routers/UdcRoutes.ts`).

**Why.** A route has up to a dozen settings (adapter, role module, required fields, regex, filters, logical delete, transaction, permission, credits...). The chain reads like a sentence, and a tool (the OpenAPI probe) can stop at `build()` to read what the route declared.

**Alternative discarded.** A constructor with a long parameter list (unreadable), or an options object with no `build()` step (nowhere to stop and inspect).

```ts
// tenshi/builtin/udc/routers/UdcRoutes.ts
const requestHandler : RequestHandler =
        new RequestHandlerBuilder(res,req)
        .setAdapter(new UdcDTO(req))
        .setMethod("insertUdc")
        .setRequiredFiles(requiredBodyList)
        .isValidateRole("UNIT_DYNAMIC_CENTRAL")
        .build();
```

**Mini-exercise.** Open `UdcRoutes.ts`, find the `delete` route and list what it declares that `add` does not (`isLogicalDelete`, `setDynamicRoleValidationByEntityField`). What does each add to the request?

## Singleton

**What.** One shared instance per process.

**Where.** `ConfigManager.getInstance()` in `tenshi/config/ConfigManager.ts`; `Database.getInstance()` (one connection pool; tested for concurrent callers); `EmailService.getInstance()`; `JWTService.getInstance()` in `tenshi/helpers/JWT.ts`; module-level singletons such as `eventBus`, `jobQueue` and `moduleRegistry`.

**Why.** One configuration, one pool and one role list per process. Tenshi adds `resetInstance()` helpers **for tests only**, so a test can start from a clean state.

**Alternative discarded.** Passing every dependency through constructors everywhere (dependency injection container). It is more flexible but heavier for a framework whose services are used by generated code. The price of the singleton is global state; tests must reset it.

```ts
// tenshi/config/ConfigManager.ts
public static getInstance(configPath?: string): ConfigManager {
    if (!ConfigManager.instance) {
        ConfigManager.instance = new ConfigManager(resolveConfigPath(configPath));
    }
    return ConfigManager.instance;
}
```

**Mini-exercise.** In `test/integration/GenericRepository.test.ts` read `the connection is a singleton, also for concurrent callers`. What would break if two concurrent callers each created a pool?

## Repository

**What.** The only layer that talks to the database; it hides queries behind methods.

**Where.** `tenshi/generics/Repository/GenericRepository.ts` (contract in `IGenericRepository.ts`); specific repositories such as `tenshi/builtin/udc/repositories/UdcRepository.ts`.

**Why.** Controllers and services never see SQL, so rules such as the *scope* (a `where` that limits which rows can change), logical delete and the tenant filter live in one place. In `update`, a row outside the scope is simply not found.

**Alternative discarded.** Active-record style (`entity.save()` called from controllers). It scatters the tenant and owner checks.

```ts
// tenshi/generics/Repository/IGenericRepository.ts
/**
 * Updates the row [id] inside the optional scope [options] (only its where is used).
 * Returns null, and changes nothing, when the row is not found in that scope.
 */
update(id: number|string, newData: Partial<any>, hasLogicalDeleted : boolean, options?: FindManyOptions | null): Promise<any | null>;
```

**Mini-exercise.** Run `npx jest test/integration/GenericRepository.test.ts` (needs the test database, see [Testing](TESTING.md)) and read `Update changes a row inside the scope and refuses one outside it`.

## Unit of Work (transactions)

**What.** Several writes that succeed or fail together.

**Where.** `tenshi/persistance/Transaction.ts` (`withTransaction`), `tenshi/persistance/TransactionScope.ts` (the transaction "in course" kept in `AsyncLocalStorage`), `tenshi/generics/RequestHandler/RequestTransaction.ts` (`.transactional()` on a route).

**Why.** Any `GenericRepository` used while the work runs joins the transaction without receiving a manager. Nested calls open **savepoints**. Events published inside wait for the commit and are dropped on rollback. A deadlock or lock timeout retries the whole transaction (`DB.TRANSACTION_RETRIES`, default 2). See [Transactions and concurrency](core/transactions-and-concurrency.md) and [ADR 0009](adr/0009-ambient-transactions-and-savepoints.md).

**Alternative discarded.** Passing an `EntityManager` through every method signature: noisy, and easy to forget.

```ts
// tenshi/persistance/Transaction.ts (header comment)
await withTransaction(async (manager) => {
    const user = await userRepository.add(newUser);                 // joins the transaction
    await identityRepository.withManager(manager).add({ ... });     // the same, said explicitly
});
```

**Mini-exercise.** Read `if the SECOND write fails, the FIRST one is rolled back too, and the error reaches the caller` in `test/integration/Transactions.test.ts`. Then write down why emails and HTTP calls do not belong inside a transaction.

## Observer (EventBus)

**What.** Publishers announce what happened; subscribers react without the publisher knowing them.

**Where.** `tenshi/events/EventBus.ts`, the typed events in `tenshi/events/TenshiEvents.ts`; subscribers in `tenshi/audit/AuditSubscribers.ts`, notifications, webhooks (`tenshi/webhooks/WebhookDispatcher.ts`).

**Why.** Modules react to each other (`user.registered` creates a welcome notification, `payment.succeeded` triggers webhooks) without importing each other. A subscriber that throws never breaks the request. Durable subscribers (`onDurable`) turn the event into a queued job.

**Alternative discarded.** Direct calls between modules, which create import cycles and make a module impossible to turn off.

```ts
// tenshi/events/EventBus.ts
async publish<K extends keyof Events>(event: K, payload: Events[K]): Promise<void> {
    if (runAfterCommit(() => this.publishNow(event, payload))) {
        return;
    }
    await this.publishNow(event, payload);
}
```

**Mini-exercise.** In `test/unit/EventBus.test.ts` read `reports the error of a subscriber and still runs the others`. Then in `test/unit/TransactionsAndPayments.test.ts` read `an event published inside a transaction waits for the commit`.

## State Machine (payments)

**What.** A table of the only allowed changes of state.

**Where.** `tenshi/payments/PaymentStateMachine.ts` (`PAYMENT_TRANSITIONS`, `canTransition`, `assertTransition`). Every change of `payments.status` goes through it, whoever asks: a provider answer, a webhook, the reconciliation job or an admin.

**Why.** A late webhook (a `payment_failed` after the payment succeeded and was refunded) is refused instead of breaking history. The state `unknown` models "the provider gave no clear answer", which must never be marked failed by itself ([ADR 0004](adr/0004-unknown-payment-state.md)).

**Alternative discarded.** `if (status === ...)` checks spread across services and webhook handlers: each path would allow different changes.

```ts
// tenshi/payments/PaymentStateMachine.ts
export const PAYMENT_TRANSITIONS: Readonly<Record<PaymentStatus, ReadonlyArray<PaymentStatus>>> = Object.freeze({
    pending: ["requires_action", "unknown", "succeeded", "failed", "canceled"],
    requires_action: ["pending", "unknown", "succeeded", "failed", "canceled"],
    unknown: ["pending", "requires_action", "succeeded", "failed", "canceled"],
    succeeded: ["partially_refunded", "refunded"],
    partially_refunded: ["partially_refunded", "refunded"],
    failed: [],
    canceled: [],
    refunded: [],
});
```

**Mini-exercise.** Open `test/unit/PaymentBasics.test.ts` and `test/unit/BillingBasics.test.ts` (both call `canTransition`/`assertTransition`). Draw the diagram from the table, and say which three states are final.

## Chain of Responsibility (middlewares)

**What.** A request passes through handlers in order; each one can answer or call `next()`.

**Where.** `tenshi/app/App.ts` (`createApp`) mounts the chain; the handlers are in `tenshi/middlewares/` (`RequestIdMiddleware`, `CorsHandlerMiddleware`, `MaintenanceMiddleware`, `RateLimitMiddleware`, `StartMiddleware`, `LoggingHandlerMiddleware`, `HttpCacheMiddleware`, `RouteNotFoundMiddleware`, `ErrorHandlerMiddleware`).

**Why.** Security that must apply to **every** request (CORS, rate limit, JWT and API key) lives in one place, so no route can forget it. Order matters: `/health` is mounted before maintenance and the rate limit so a probe always answers.

**Alternative discarded.** Checking the JWT inside each route: one forgotten check is a security hole.

```ts
// tenshi/app/App.ts
//rate limit for dos attack middleware (SERVER.RATE_LIMIT, independent of IS_DEBUGGING)
app.use(RateLimitMiddleware);

//middleware to validate JWT and secret key
app.use(StartMiddleware);
//logging handler
app.use(LoggingHandlerMiddleware);
```

**Mini-exercise.** In `test/unit/RateLimitMiddleware.test.ts` find what a client that exceeds the limit receives, then move (in your head) the rate limit *after* `StartMiddleware`: what changes for anonymous attackers?

## Registry

**What.** A map where parts register themselves and others look them up.

**Where.**
- Modules: `tenshi/modules/ModuleRegistry.ts` (`moduleRegistry`), filled by `src/appModules.ts`.
- Routes (for the contract): `tenshi/openapi/RouteRegistry.ts` (`routeRegistry`).
- Prompts: `tenshi/ai/prompts/PromptRegistry.ts` (`prompts.get(key)`).
- Guardrails: `tenshi/ai/guardrails/Guardrails.ts` (`registerGuardrail`).
- Job types: `tenshi/queue/JobQueue.ts` (`register(type, handler)`).
- Payment purposes: `tenshi/payments/PaymentPurposes.ts` (`registerPaymentPurpose`).

**Why.** The framework stays closed and the application extends it: a new guardrail, job type or module is a registration, not an edit of Tenshi. Names are unique, and registering the same name again replaces the old entry, so registering twice is harmless.

**Alternative discarded.** Hard-coded lists inside the framework (every application would have to edit them) or filesystem scanning (slow, implicit, hard to test).

```ts
// tenshi/queue/JobQueue.ts
/** Registers (or replaces) the handler of [type]. Safe to call again with the same type. */
register<Payload = any>(type: string, handler: JobHandler<Payload>, options: JobTypeOptions = {}): void {
    if (typeof type !== "string" || type.trim() === "" || type.length > 100) {
        throw new Error("A job type needs a name of 1 to 100 characters");
    }
    if (typeof handler !== "function") {
        throw new Error(`The handler of the job type "${type}" must be a function`);
    }
    this.handlers.set(type, { handler, options });
}
```

**Mini-exercise.** Run `npx jest test/unit/ModuleRegistry.test.ts --coverage=false`. Find the test that proves a module that is off stops its job types being taken (`the job types of a module that is off are not taken by the worker (they wait)`).

## Outbox

**What.** Write the "message to send" in the same database transaction as the business change, and let a separate process deliver it. It removes the window where the data is saved but the message is lost.

**Where in Tenshi.** The pieces exist, the full pattern does not.
- Exists: the durable queue (`tenshi/queue/JobQueue.ts`, table `jobs`, retries, lease, idempotency keys) and `EnqueueOptions.manager`, which lets code write a job **inside** a transaction in course.
- Not complete: `eventBus.onDurable` (`tenshi/events/EventBus.ts`) enqueues the job when the event is published, which inside a transaction is **after the commit**. If the process dies between the commit and the enqueue, that one event is lost.
- **Planned for 2.1:** a transactional outbox for events (the event row is written in the same transaction and a relay moves it to the queue).

**Why it matters.** Today you get "at least once" delivery *after* the job exists, and handlers are required to be idempotent. Work that must never be lost in the same instant as a payment should call `jobQueue.enqueue(..., { manager })` inside its own transaction.

**Alternative discarded for 2.0.** Distributed transactions or a message broker (Kafka, RabbitMQ): too heavy for a framework that runs on one database.

```ts
// tenshi/queue/JobQueue.ts (EnqueueOptions)
/** The same key twice gives the same job (it is created once) */
idempotencyKey?: string | null;
/** The manager of a transaction in course: the job is written inside it */
manager?: EntityManager | null;
```

**Mini-exercise.** Read `writes the event as a job of type event:<name> and runs the handler from the job` in `test/unit/QueueBasics.test.ts`, then explain in two sentences why `onDurable` needs an idempotent handler.

## Circuit Breaker

**What.** After N consecutive failures, stop calling a failing service for a while ("open" the circuit), so you fail fast and give it time to recover.

**Where in Tenshi.** **Absent as a pattern; planned for 2.1.** What exists today around provider failures:
- bounded retries with exponential backoff and a concurrency limit in `tenshi/ai/http/AIHttpClient.ts` (`AI.MAX_RETRIES`, `AI.RETRY_BASE_DELAY_MS`, `AI.MAX_CONCURRENCY`);
- `tenshi/ai/providers/FallbackProvider.ts`: when the primary is down (timeout, 429, 5xx after its retries) a second provider answers;
- the payment state `unknown` plus the reconciliation job, which never guess about a payment;
- job retries with backoff and a dead state in the queue.

**Why it is not there yet.** Retries and fallback cover the common cases; a breaker adds shared state across processes that has to be designed with the cache layer.

```ts
// tenshi/ai/providers/FallbackProvider.ts
/*
    A provider made of two: the primary answers, and when it is down (unreachable, timeout, 429 or
    5xx after its retries) the fallback answers instead (AI.FALLBACK_PROFILE).
*/
export class FallbackProvider implements IAIProvider {
```

**Mini-exercise.** Sketch where a breaker would sit (hint: around `AIHttpClient`) and which state it needs to share between the processes of a cluster.

---

## Summary table

| Pattern | Main file | Status |
|---|---|---|
| Adapter | `tenshi/ai/providers/IAIProvider.ts` | in use |
| Factory | `tenshi/payments/PaymentProviderFactory.ts` | in use |
| Strategy | `tenshi/services/EmailServices/EmailService.ts` | in use |
| Builder | `tenshi/generics/RequestHandler/RequestHandlerBuilder.ts` | in use |
| Singleton | `tenshi/config/ConfigManager.ts` | in use |
| Repository | `tenshi/generics/Repository/GenericRepository.ts` | in use |
| Unit of Work | `tenshi/persistance/Transaction.ts` | in use |
| Observer | `tenshi/events/EventBus.ts` | in use |
| State Machine | `tenshi/payments/PaymentStateMachine.ts` | in use |
| Chain of Responsibility | `tenshi/app/App.ts` + `tenshi/middlewares/` | in use |
| Registry | `tenshi/modules/ModuleRegistry.ts` and others | in use |
| Outbox | `tenshi/queue/JobQueue.ts` (`manager` option) | partial; event outbox planned for 2.1 |
| Circuit Breaker | none | planned for 2.1 |
