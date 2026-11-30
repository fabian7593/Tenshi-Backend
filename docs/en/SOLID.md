# SOLID in Tenshi

SOLID is five rules for object-oriented design. This page shows each one **in the real code of Tenshi**: a file, a short excerpt, what would break without it, and one question you may get in an interview.

## Contents

- [S: Single Responsibility](#s-single-responsibility)
- [O: Open/Closed](#o-openclosed)
- [L: Liskov Substitution](#l-liskov-substitution)
- [I: Interface Segregation](#i-interface-segregation)
- [D: Dependency Inversion](#d-dependency-inversion)
- [Summary](#summary)

Related: [Patterns](PATTERNS.md), [Architecture](ARCHITECTURE.md), [ADRs](adr/README.md).

---

## S: Single Responsibility

> A class should have one reason to change.

**In Tenshi.** `tenshi/payments/PaymentStateMachine.ts` does one thing: it says which payment state changes are allowed. It does not talk to providers, the database or the event bus.

```ts
// tenshi/payments/PaymentStateMachine.ts
/** Throws PaymentError("invalid_transition") unless [from] -> [to] is allowed. */
export function assertTransition(from: string, to: string): void {
    if (!canTransition(from, to)) {
        throw new PaymentError("invalid_transition", `A payment cannot go from ${from} to ${to}`);
    }
}
```

The same idea runs through the layers: the **service** checks and handles errors (`tenshi/generics/Services/GenericService.ts`), the **repository** talks to the database (`tenshi/generics/Repository/GenericRepository.ts`), the **controller** orchestrates.

**What would break otherwise.** If every webhook handler, admin action and job carried its own `if (status === ...)`, the rules would drift. A late `payment_failed` webhook could overwrite a refunded payment in one path and be refused in another. One place means one test (`test/unit/PaymentBasics.test.ts`).

**Interview question.** *"How do you know a class has too many responsibilities?"* Answer with Tenshi: when a change in business rules (payment states) and a change in plumbing (HTTP calls to a provider) would edit the same file. Tenshi keeps them in the state machine and the provider adapters.

## O: Open/Closed

> Open for extension, closed for modification.

**In Tenshi.** The AI guardrails (`tenshi/ai/guardrails/Guardrails.ts`) ship with built-in steps, and an application adds its own **without touching the framework**:

```ts
// tenshi/ai/guardrails/Guardrails.ts
/** The guardrails an application added (after the ones of Tenshi). */
const custom: Guardrail[] = [];

/** Adds a guardrail of the application (a name already used is replaced). */
export function registerGuardrail(guard: Guardrail): void {
    unregisterGuardrail(guard.name);
    custom.push(guard);
}
```

The same shape: job types (`jobQueue.register`), payment purposes (`registerPaymentPurpose`), modules (`defineModule` + `src/appModules.ts`), prompts (files in `src/prompts`), `PaymentProviderFactory.useProvider`.

**Honest note.** Adding a *built-in* provider still edits a `switch` in its factory (`PaymentProviderFactory.create`): the factory is closed only for the callers, not for its maintainers. The registries above are the fully open parts.

**What would break otherwise.** Every application that needs one extra guardrail would fork Tenshi, and every upgrade would conflict with its changes.

**Interview question.** *"Show me Open/Closed in a real project."* Answer: `registerGuardrail`: new behaviour is added by registering an object, and the code that runs the guardrails (`activeGuardrails`) never changes.

## L: Liskov Substitution

> A subtype must work wherever its parent type is expected.

**In Tenshi.** `FakeProvider`, `OllamaProvider`, `AnthropicProvider` and `FallbackProvider` all implement `IAIProvider`, and `AIClient` uses any of them the same way. `FallbackProvider` even wraps two providers and is still an `IAIProvider`, taking care not to promise more than it can do:

```ts
// tenshi/ai/providers/FallbackProvider.ts
constructor(private readonly primary: IAIProvider, private readonly fallback: IAIProvider) {
    this.name = primary.name;
    this.defaultModel = primary.defaultModel;
    this.defaultEmbeddingModel = primary.defaultEmbeddingModel;
    // Streaming only when both can (the fallback must be able to take over)
    this.capabilities = { ...primary.capabilities, streaming: primary.capabilities.streaming && fallback.capabilities.streaming };
}
```

Another example is the in-memory test doubles (`MemoryUsageRecorder`, `MemoryRunStore`) that replace their database versions in unit tests with the same contract.

**What would break otherwise.** If `FallbackProvider` advertised streaming when the fallback could not stream, the caller would call `chatStream` and crash exactly when the primary was down, the worst moment. Tests could not use a fake provider if it behaved differently from the real ones (`test/unit/AIFakeAndFactory.test.ts`).

**Interview question.** *"What is a Liskov violation you can spot in a class hierarchy?"* A subclass that throws "not supported" for a method the parent promises. Tenshi avoids it by making `capabilities` explicit (and `chatStream` optional in the interface) instead of pretending.

## I: Interface Segregation

> Clients should not depend on methods they do not use.

**In Tenshi.** A module does not receive the whole event bus or the whole job queue. `defineModule` hands it only the methods it may use:

```ts
// tenshi/modules/defineModule.ts
/** The event bus as a module sees it: its subscribers only run while the module is on. */
export type ModuleEventBus = Pick<EventBus<TenshiEventMap>, "on" | "onDurable" | "off">;

/** The durable queue as a module sees it: its job types are only taken while the module is on. */
export type ModuleJobQueue = Pick<JobQueue, "register">;
```

`IGenericRepository` also keeps the extras optional (`updateWithChanges?`, `withManager?`), so a small custom repository need not implement them.

**What would break otherwise.** With the full bus, a module could call `publish` for events that are not its own, or `drain()`, or clear subscribers of another module. Giving the narrow type makes the module's reach visible in its signature and lets the registry control activation.

**Interview question.** *"How do you apply Interface Segregation in TypeScript?"* Use `Pick`/small interfaces for the consumer's view. In Tenshi, `Pick<JobQueue, "register">` is the whole queue API a module sees.

## D: Dependency Inversion

> Depend on abstractions, not on concrete classes.

**In Tenshi.** `GenericController` depends on `IGenericRepository` and `IGenericService`, not on TypeORM or on one service class. A module can pass its own repository (the UDC module passes `UdcRepository`, which adds caching), and tests pass doubles:

```ts
// tenshi/generics/Controller/GenericController.ts
constructor(entityType: EntityTarget<any>, repositoryClass: IGenericRepository | null = null, service: IGenericService = new GenericService()) {
```

The same inversion appears with AI (`AIClient` knows `IAIProvider`), payments (`IPaymentProvider`), file storage (`IFileStorage`), email (`IEmailTransporter`), cache (`ICacheStore`), and in the direction of the repository layout: the framework never imports application code, it only loads the composition by convention ([ADR 0001](adr/0001-framework-and-app-split.md)).

**What would break otherwise.** Business services would import `StripeProvider` or `ioredis` directly. Tests would need real services, optional dependencies would become mandatory, and `npm ci --omit=optional` would break the app.

**Interview question.** *"Dependency Inversion vs dependency injection?"* Inversion is the principle (depend on `IPaymentProvider`); injection is a technique (pass the provider in). Tenshi uses inversion everywhere and injection where it pays: constructor arguments and `useProvider()`/`useTransporter()` for replacements, without a full container.

---

## Summary

| Principle | Example | File |
|---|---|---|
| S | State machine owns payment rules | `tenshi/payments/PaymentStateMachine.ts` |
| O | Register guardrails, jobs, modules | `tenshi/ai/guardrails/Guardrails.ts` |
| L | `FallbackProvider` is an `IAIProvider` | `tenshi/ai/providers/FallbackProvider.ts` |
| I | A module sees `Pick<JobQueue, "register">` | `tenshi/modules/defineModule.ts` |
| D | The controller takes interfaces | `tenshi/generics/Controller/GenericController.ts` |
