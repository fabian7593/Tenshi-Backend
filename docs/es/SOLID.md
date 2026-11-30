# SOLID en Tenshi

> English: [docs/en/SOLID.md](../en/SOLID.md)

SOLID son cinco reglas para el diseño orientado a objetos. Esta página muestra cada una **en el código real de Tenshi**: un archivo, un fragmento corto, qué se rompería sin ella y una pregunta que te pueden hacer en una entrevista.

## Contenido

- [S: Responsabilidad única (Single Responsibility)](#s-responsabilidad-única-single-responsibility)
- [O: Abierto/Cerrado (Open/Closed)](#o-abiertocerrado-openclosed)
- [L: Sustitución de Liskov (Liskov Substitution)](#l-sustitución-de-liskov-liskov-substitution)
- [I: Segregación de interfaces (Interface Segregation)](#i-segregación-de-interfaces-interface-segregation)
- [D: Inversión de dependencias (Dependency Inversion)](#d-inversión-de-dependencias-dependency-inversion)
- [Resumen](#resumen)

Relacionado: [Patrones](PATTERNS.md), [Arquitectura](ARCHITECTURE.md), [ADRs](adr/README.md).

---

## S: Responsabilidad única (Single Responsibility)

> Una clase debe tener una sola razón para cambiar.

**En Tenshi.** `tenshi/payments/PaymentStateMachine.ts` hace una sola cosa: dice qué cambios de estado de un pago están permitidos. No habla con proveedores, ni con la base de datos, ni con el bus de eventos.

```ts
// tenshi/payments/PaymentStateMachine.ts
/** Throws PaymentError("invalid_transition") unless [from] -> [to] is allowed. */
export function assertTransition(from: string, to: string): void {
    if (!canTransition(from, to)) {
        throw new PaymentError("invalid_transition", `A payment cannot go from ${from} to ${to}`);
    }
}
```

La misma idea recorre las capas: el **service** revisa y maneja errores (`tenshi/generics/Services/GenericService.ts`), el **repositorio** habla con la base de datos (`tenshi/generics/Repository/GenericRepository.ts`), el **controller** orquesta.

**Qué se rompería sin esto.** Si cada manejador de webhook, acción de admin y job llevara su propio `if (status === ...)`, las reglas se irían desviando. Un `payment_failed` tardío podría sobrescribir un pago reembolsado en un camino y ser rechazado en otro. Un solo lugar significa una sola prueba (`test/unit/PaymentBasics.test.ts`).

**Pregunta de entrevista.** *«¿Cómo sabes que una clase tiene demasiadas responsabilidades?»* Responde con Tenshi: cuando un cambio en las reglas del negocio (los estados de un pago) y un cambio en la plomería (las llamadas HTTP a un proveedor) editarían el mismo archivo. Tenshi los mantiene en la máquina de estados y en los adaptadores («Adapter») de proveedores.

## O: Abierto/Cerrado (Open/Closed)

> Abierto para extensión, cerrado para modificación.

**En Tenshi.** Los «guardrails» (barreras de seguridad) de IA (`tenshi/ai/guardrails/Guardrails.ts`) vienen con pasos incluidos, y una aplicación agrega los suyos **sin tocar el framework**:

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

La misma forma aparece en: los tipos de job (`jobQueue.register`), los propósitos de pago (`registerPaymentPurpose`), los módulos (`defineModule` + `src/appModules.ts`), los prompts (archivos en `src/prompts`) y `PaymentProviderFactory.useProvider`.

**Nota honesta.** Agregar un proveedor *incluido* todavía edita un `switch` en su fábrica («Factory», `PaymentProviderFactory.create`): la fábrica está cerrada solo para quienes la llaman, no para quienes la mantienen. Los registros de arriba son las partes completamente abiertas.

**Qué se rompería sin esto.** Cada aplicación que necesitara un guardrail extra tendría que hacer un fork de Tenshi, y cada actualización chocaría con sus cambios.

**Pregunta de entrevista.** *«Muéstrame Abierto/Cerrado en un proyecto real.»* Respuesta: `registerGuardrail`: el comportamiento nuevo se agrega registrando un objeto, y el código que ejecuta los guardrails (`activeGuardrails`) nunca cambia.

## L: Sustitución de Liskov (Liskov Substitution)

> Un subtipo debe funcionar en cualquier lugar donde se espere su tipo padre.

**En Tenshi.** `FakeProvider`, `OllamaProvider`, `AnthropicProvider` y `FallbackProvider` implementan todos `IAIProvider`, y `AIClient` usa cualquiera de ellos de la misma manera. `FallbackProvider` incluso envuelve a dos proveedores y sigue siendo un `IAIProvider`, cuidando de no prometer más de lo que puede hacer:

```ts
// tenshi/ai/providers/FallbackProvider.ts
constructor(private readonly primary: IAIProvider, private readonly fallback: IAIProvider) {
    this.name = primary.name;
    this.defaultModel = primary.defaultModel;
    this.defaultEmbeddingModel = primary.defaultEmbeddingModel;
    // Streaming solo cuando ambos pueden (el de respaldo debe poder tomar el relevo)
    this.capabilities = { ...primary.capabilities, streaming: primary.capabilities.streaming && fallback.capabilities.streaming };
}
```

Otro ejemplo son los dobles de prueba en memoria (`MemoryUsageRecorder`, `MemoryRunStore`) que reemplazan a sus versiones con base de datos en las pruebas unitarias, con el mismo contrato.

**Qué se rompería sin esto.** Si `FallbackProvider` anunciara streaming cuando el de respaldo no puede hacerlo, quien lo llama usaría `chatStream` y fallaría justo cuando el principal está caído, el peor momento. Las pruebas no podrían usar un proveedor falso si se comportara distinto de los reales (`test/unit/AIFakeAndFactory.test.ts`).

**Pregunta de entrevista.** *«¿Qué violación de Liskov puedes detectar en una jerarquía de clases?»* Una subclase que lanza «not supported» en un método que el padre promete. Tenshi lo evita haciendo explícitas las `capabilities` (y `chatStream` opcional en la interfaz) en vez de aparentar.

## I: Segregación de interfaces (Interface Segregation)

> Los clientes no deben depender de métodos que no usan.

**En Tenshi.** Un módulo no recibe el bus de eventos completo ni la cola de jobs completa. `defineModule` le entrega solo los métodos que puede usar:

```ts
// tenshi/modules/defineModule.ts
/** The event bus as a module sees it: its subscribers only run while the module is on. */
export type ModuleEventBus = Pick<EventBus<TenshiEventMap>, "on" | "onDurable" | "off">;

/** The durable queue as a module sees it: its job types are only taken while the module is on. */
export type ModuleJobQueue = Pick<JobQueue, "register">;
```

`IGenericRepository` también deja los extras como opcionales (`updateWithChanges?`, `withManager?`), así que un repositorio propio pequeño no necesita implementarlos.

**Qué se rompería sin esto.** Con el bus completo, un módulo podría llamar a `publish` para eventos que no son suyos, o a `drain()`, o borrar los suscriptores de otro módulo. Entregar el tipo estrecho hace visible en su firma hasta dónde llega el módulo y deja que el registro controle la activación.

**Pregunta de entrevista.** *«¿Cómo aplicas la Segregación de interfaces en TypeScript?»* Usa `Pick` o interfaces pequeñas para la vista del consumidor. En Tenshi, `Pick<JobQueue, "register">` es toda la API de la cola que ve un módulo.

## D: Inversión de dependencias (Dependency Inversion)

> Depende de abstracciones, no de clases concretas.

**En Tenshi.** `GenericController` depende de `IGenericRepository` y de `IGenericService`, no de TypeORM ni de una clase de service concreta. Un módulo puede pasar su propio repositorio (el módulo UDC pasa `UdcRepository`, que agrega caché), y las pruebas pasan dobles:

```ts
// tenshi/generics/Controller/GenericController.ts
constructor(entityType: EntityTarget<any>, repositoryClass: IGenericRepository | null = null, service: IGenericService = new GenericService()) {
```

La misma inversión aparece con la IA (`AIClient` conoce `IAIProvider`), los pagos (`IPaymentProvider`), el almacenamiento de archivos (`IFileStorage`), el email (`IEmailTransporter`), la caché (`ICacheStore`), y en la dirección de la estructura del repositorio: el framework nunca importa código de la aplicación, solo carga la composición por convención ([ADR 0001](adr/0001-framework-and-app-split.md)).

**Qué se rompería sin esto.** Los services de negocio importarían `StripeProvider` o `ioredis` directamente. Las pruebas necesitarían servicios reales, las dependencias opcionales se volverían obligatorias y `npm ci --omit=optional` rompería la aplicación.

**Pregunta de entrevista.** *«¿Inversión de dependencias frente a inyección de dependencias?»* La inversión es el principio (depender de `IPaymentProvider`); la inyección es una técnica (pasar el proveedor desde afuera). Tenshi usa la inversión en todas partes y la inyección donde vale la pena: argumentos del constructor y `useProvider()`/`useTransporter()` para los reemplazos, sin un contenedor completo.

---

## Resumen

| Principio | Ejemplo | Archivo |
|---|---|---|
| S | La máquina de estados es dueña de las reglas de pago | `tenshi/payments/PaymentStateMachine.ts` |
| O | Registrar guardrails, jobs, módulos | `tenshi/ai/guardrails/Guardrails.ts` |
| L | `FallbackProvider` es un `IAIProvider` | `tenshi/ai/providers/FallbackProvider.ts` |
| I | Un módulo ve `Pick<JobQueue, "register">` | `tenshi/modules/defineModule.ts` |
| D | El controller recibe interfaces | `tenshi/generics/Controller/GenericController.ts` |
