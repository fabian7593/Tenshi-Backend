# Patrones de diseño en Tenshi

> English: [docs/en/PATTERNS.md](../en/PATTERNS.md)

Cada patrón de abajo responde seis preguntas: qué es, dónde vive en Tenshi, por qué se usa, qué alternativa se descartó, un fragmento de código real y un ejercicio pequeño. Las rutas son relativas al repositorio y se comprobaron contra el código.

## Contenido

- [Adapter (adaptador)](#adapter-adaptador)
- [Factory (fábrica)](#factory-fábrica)
- [Strategy (estrategia)](#strategy-estrategia)
- [Builder (RequestHandlerBuilder)](#builder-requesthandlerbuilder)
- [Singleton](#singleton)
- [Repository (repositorio)](#repository-repositorio)
- [Unit of Work (transacciones)](#unit-of-work-transacciones)
- [Observer (EventBus)](#observer-eventbus)
- [State Machine (pagos)](#state-machine-pagos)
- [Chain of Responsibility (middlewares)](#chain-of-responsibility-middlewares)
- [Registry (registro)](#registry-registro)
- [Outbox](#outbox)
- [Circuit Breaker (cortacircuitos)](#circuit-breaker-cortacircuitos)
- [Tabla resumen](#tabla-resumen)

Relacionado: [Arquitectura](ARCHITECTURE.md), [SOLID](SOLID.md), los [ADR](adr/README.md).

---

## Adapter (adaptador)

**Qué es.** Una clase que traduce la API de un proveedor a una interfaz que tu código ya conoce.

**Dónde está.** `tenshi/ai/providers/IAIProvider.ts` con `OpenAICompatibleProvider`, `OllamaProvider`, `AnthropicProvider`, `GeminiProvider`, `FakeProvider`; `tenshi/payments/providers/IPaymentProvider.ts` (Fake, Stripe, PayPal, Tilopay, Manual); `tenshi/persistance/DataBaseHelper/IDatabaseAdapter.ts` (MariaDB, MySQL, PostgreSQL, SQL Server); transportes de correo, almacenamiento de archivos, proveedores de OAuth.

**Por qué.** El código de negocio pide "chat" o "reembolso" y nunca sabe qué proveedor responde. Cambiar de proveedor es un cambio de configuración, y las pruebas usan un falso que no necesita red.

**Alternativa descartada.** Llamar al SDK o a la API HTTP de cada proveedor directamente desde los servicios. Esparce detalles del proveedor por todas partes y hace que las pruebas dependan de servicios reales.

```ts
// tenshi/ai/providers/IAIProvider.ts
export interface IAIProvider {
    /** "ollama", "openai", "groq", "anthropic", "gemini", "fake"... */
    readonly name: string;
    readonly capabilities: AICapabilities;
    chat(request: AIChatRequest): Promise<AIChatResult>;
    embed(request: AIEmbedRequest): Promise<AIEmbedResult>;
    /** Opcional: la respuesta pedazo a pedazo en [onDelta], y el resultado completo al final. */
    chatStream?(request: AIChatRequest, onDelta: (text: string) => void): Promise<AIChatResult>;
}
```

**Mini-ejercicio.** Ejecuta `npx jest test/unit/AIProviders.test.ts --coverage=false` y compara cómo `Anthropic adapter (Messages API)` y `Gemini adapter (generateContent)` convierten la misma petición a formas distintas de cada proveedor.

## Factory (fábrica)

**Qué es.** Un solo lugar que elige y crea la implementación correcta a partir de la configuración.

**Dónde está.** `tenshi/payments/PaymentProviderFactory.ts`, `tenshi/ai/AIProviderFactory.ts`, `tenshi/persistance/DBPersistanceFactory.ts`, `tenshi/services/EmailServices/EmailTransporterFactory.ts`, `tenshi/oauth/OAuthProviderFactory.ts`.

**Por qué.** Quien llama dice un nombre (`"stripe"`); la fábrica revisa la configuración, construye el adaptador y lo reutiliza mientras sus ajustes no cambien. Un proveedor apagado o sin llaves responde con un error claro. `useProvider()` permite que las pruebas y las aplicaciones pongan otro en su lugar.

**Alternativa descartada.** `new StripeProvider()` dentro de los servicios (difícil de probar y de cambiar), o un sistema de plugins con descubrimiento dinámico (más piezas móviles de las que necesitan cinco proveedores conocidos).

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

**Mini-ejercicio.** En `test/unit/PaymentBasics.test.ts` lee `a replacement (useProvider) is used, but a provider turned off still answers disabled`. ¿Por qué la revisión de la configuración debe ir *antes* del reemplazo?

## Strategy (estrategia)

**Qué es.** Varios algoritmos intercambiables detrás de una sola interfaz; quien llama elige uno mientras el programa corre.

**Dónde está.** `tenshi/services/EmailServices/EmailService.ts` guarda un `IEmailTransporter` (smtp, Brevo, Resend, log); los perfiles de IA eligen un proveedor en cada llamada (`getAIClient("fast")`); los modos de búsqueda de RAG; el backend de `ICacheStore` (memoria o Redis).

**Por qué.** La forma de enviar un correo puede cambiar mientras el servidor corre (recarga en caliente) o desde el código, y quienes lo usan no cambian. Tiene la misma forma que Adapter, pero aquí lo importante es *intercambiar el comportamiento*, no esconder a un proveedor.

**Alternativa descartada.** `if (provider === "smtp") ... else if ...` dentro del que envía. Cada transporte nuevo tendría que editar la misma función.

```ts
// tenshi/services/EmailServices/EmailService.ts
/** Usa desde ahora el transporte propio de la aplicación (o un doble de pruebas). */
public static useTransporter(transporter: IEmailTransporter): void {
    const service = EmailService.getInstance();
    service.transporter = transporter;
    service.custom = true;
}
```

**Mini-ejercicio.** En `test/unit/EmailTransporters.test.ts` lee `never sends by surprise: a provider without settings becomes the log transporter`. ¿Cuál es la estrategia segura por defecto y por qué?

## Builder (RequestHandlerBuilder)

**Qué es.** Una cadena de llamadas pequeñas que arma un objeto complejo, casi todas con partes opcionales.

**Dónde está.** `tenshi/generics/RequestHandler/RequestHandlerBuilder.ts`, usado por todas las rutas (por ejemplo `tenshi/builtin/udc/routers/UdcRoutes.ts`).

**Por qué.** Una ruta tiene hasta una docena de ajustes (adaptador, módulo de roles, campos obligatorios, regex, filtros, borrado lógico, transacción, permiso, créditos...). La cadena se lee como una frase, y una herramienta (la sonda de OpenAPI) puede detenerse en `build()` para leer lo que la ruta declaró.

**Alternativa descartada.** Un constructor con una lista larga de parámetros (ilegible), o un objeto de opciones sin paso `build()` (no hay dónde detenerse a inspeccionar).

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

**Mini-ejercicio.** Abre `UdcRoutes.ts`, busca la ruta `delete` y haz una lista de lo que declara y `add` no (`isLogicalDelete`, `setDynamicRoleValidationByEntityField`). ¿Qué le agrega cada una a la petición?

## Singleton

**Qué es.** Una sola instancia compartida por proceso.

**Dónde está.** `ConfigManager.getInstance()` en `tenshi/config/ConfigManager.ts`; `Database.getInstance()` (un solo pool de conexiones; probado con varios llamadores a la vez); `EmailService.getInstance()`; `JWTService.getInstance()` en `tenshi/helpers/JWT.ts`; singletons a nivel de módulo como `eventBus`, `jobQueue` y `moduleRegistry`.

**Por qué.** Una configuración, un pool y una lista de roles por proceso. Tenshi agrega métodos `resetInstance()` **solo para pruebas**, para que una prueba pueda empezar desde un estado limpio.

**Alternativa descartada.** Pasar cada dependencia por constructores en todas partes (un contenedor de inyección de dependencias). Es más flexible, pero más pesado para un framework cuyos servicios los usa código generado. El precio del singleton es el estado global; las pruebas deben reiniciarlo.

```ts
// tenshi/config/ConfigManager.ts
public static getInstance(configPath?: string): ConfigManager {
    if (!ConfigManager.instance) {
        ConfigManager.instance = new ConfigManager(resolveConfigPath(configPath));
    }
    return ConfigManager.instance;
}
```

**Mini-ejercicio.** En `test/integration/GenericRepository.test.ts` lee `the connection is a singleton, also for concurrent callers`. ¿Qué se rompería si dos llamadores concurrentes crearan cada uno su pool?

## Repository (repositorio)

**Qué es.** La única capa que habla con la base de datos; esconde las consultas detrás de métodos.

**Dónde está.** `tenshi/generics/Repository/GenericRepository.ts` (contrato en `IGenericRepository.ts`); repositorios específicos como `tenshi/builtin/udc/repositories/UdcRepository.ts`.

**Por qué.** Los controladores y los servicios nunca ven SQL, así que reglas como el *scope* (un `where` que limita qué filas se pueden cambiar), el borrado lógico y el filtro del tenant viven en un solo lugar. En `update`, una fila fuera del scope simplemente no se encuentra.

**Alternativa descartada.** El estilo active-record (`entity.save()` llamado desde los controladores). Dispersa las revisiones del tenant y del dueño.

```ts
// tenshi/generics/Repository/IGenericRepository.ts
/**
 * Actualiza la fila [id] dentro del scope opcional [options] (solo se usa su where).
 * Devuelve null, y no cambia nada, cuando la fila no se encuentra en ese scope.
 */
update(id: number|string, newData: Partial<any>, hasLogicalDeleted : boolean, options?: FindManyOptions | null): Promise<any | null>;
```

**Mini-ejercicio.** Ejecuta `npx jest test/integration/GenericRepository.test.ts` (necesita la base de datos de pruebas, mira [Pruebas](TESTING.md)) y lee `Update changes a row inside the scope and refuses one outside it`.

## Unit of Work (transacciones)

**Qué es.** Varias escrituras que se completan o fallan juntas.

**Dónde está.** `tenshi/persistance/Transaction.ts` (`withTransaction`), `tenshi/persistance/TransactionScope.ts` (la transacción "en curso" guardada en `AsyncLocalStorage`), `tenshi/generics/RequestHandler/RequestTransaction.ts` (`.transactional()` en una ruta).

**Por qué.** Cualquier `GenericRepository` usado mientras el trabajo corre se une a la transacción sin recibir un manager. Las llamadas anidadas abren **savepoints** (puntos de guardado). Los eventos publicados adentro esperan el commit y se descartan si hay rollback. Un deadlock (bloqueo mutuo) o un tiempo de espera de bloqueo reintenta toda la transacción (`DB.TRANSACTION_RETRIES`, por defecto 2). Mira [Transacciones y concurrencia](core/transactions-and-concurrency.md) y el [ADR 0009](adr/0009-ambient-transactions-and-savepoints.md).

**Alternativa descartada.** Pasar un `EntityManager` por la firma de cada método: es ruidoso y fácil de olvidar.

```ts
// tenshi/persistance/Transaction.ts (comentario de encabezado)
await withTransaction(async (manager) => {
    const user = await userRepository.add(newUser);                 // se une a la transacción
    await identityRepository.withManager(manager).add({ ... });     // lo mismo, dicho explícitamente
});
```

**Mini-ejercicio.** Lee `if the SECOND write fails, the FIRST one is rolled back too, and the error reaches the caller` en `test/integration/Transactions.test.ts`. Luego escribe por qué los correos y las llamadas HTTP no van dentro de una transacción.

## Observer (EventBus)

**Qué es.** Los publicadores anuncian lo que pasó; los suscriptores reaccionan sin que el publicador los conozca.

**Dónde está.** `tenshi/events/EventBus.ts`, los eventos tipados en `tenshi/events/TenshiEvents.ts`; suscriptores en `tenshi/audit/AuditSubscribers.ts`, notificaciones, webhooks (`tenshi/webhooks/WebhookDispatcher.ts`).

**Por qué.** Los módulos reaccionan entre sí (`user.registered` crea una notificación de bienvenida, `payment.succeeded` dispara webhooks) sin importarse unos a otros. Un suscriptor que lanza un error nunca rompe la petición. Los suscriptores durables (`onDurable`) convierten el evento en un trabajo («job») en cola.

**Alternativa descartada.** Llamadas directas entre módulos, que crean ciclos de importación y hacen imposible apagar un módulo.

```ts
// tenshi/events/EventBus.ts
async publish<K extends keyof Events>(event: K, payload: Events[K]): Promise<void> {
    if (runAfterCommit(() => this.publishNow(event, payload))) {
        return;
    }
    await this.publishNow(event, payload);
}
```

**Mini-ejercicio.** En `test/unit/EventBus.test.ts` lee `reports the error of a subscriber and still runs the others`. Luego, en `test/unit/TransactionsAndPayments.test.ts`, lee `an event published inside a transaction waits for the commit`.

## State Machine (pagos)

**Qué es.** Una tabla con los únicos cambios de estado permitidos.

**Dónde está.** `tenshi/payments/PaymentStateMachine.ts` (`PAYMENT_TRANSITIONS`, `canTransition`, `assertTransition`). Todo cambio de `payments.status` pasa por ahí, lo pida quien lo pida: la respuesta de un proveedor, un webhook, el trabajo de conciliación o un administrador.

**Por qué.** Un webhook tardío (un `payment_failed` después de que el pago se completó y se reembolsó) se rechaza en lugar de romper el historial. El estado `unknown` representa "el proveedor no dio una respuesta clara", que nunca debe marcarse como fallido por sí solo ([ADR 0004](adr/0004-unknown-payment-state.md)).

**Alternativa descartada.** Revisiones `if (status === ...)` repartidas entre servicios y manejadores de webhooks: cada camino permitiría cambios distintos.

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

**Mini-ejercicio.** Abre `test/unit/PaymentBasics.test.ts` y `test/unit/BillingBasics.test.ts` (los dos llaman a `canTransition`/`assertTransition`). Dibuja el diagrama a partir de la tabla y di cuáles tres estados son finales.

## Chain of Responsibility (middlewares)

**Qué es.** Una petición pasa por manejadores en orden; cada uno puede responder o llamar a `next()`.

**Dónde está.** `tenshi/app/App.ts` (`createApp`) monta la cadena; los manejadores están en `tenshi/middlewares/` (`RequestIdMiddleware`, `CorsHandlerMiddleware`, `MaintenanceMiddleware`, `RateLimitMiddleware`, `StartMiddleware`, `LoggingHandlerMiddleware`, `HttpCacheMiddleware`, `RouteNotFoundMiddleware`, `ErrorHandlerMiddleware`).

**Por qué.** La seguridad que debe aplicarse a **toda** petición (CORS, límite de peticiones, JWT y API key) vive en un solo lugar, así que ninguna ruta puede olvidarla. El orden importa: `/health` se monta antes del mantenimiento y del límite de peticiones para que una sonda siempre responda.

**Alternativa descartada.** Revisar el JWT dentro de cada ruta: una revisión olvidada es un agujero de seguridad.

```ts
// tenshi/app/App.ts
// middleware de límite de peticiones contra ataques dos (SERVER.RATE_LIMIT, independiente de IS_DEBUGGING)
app.use(RateLimitMiddleware);

// middleware que valida el JWT y la llave secreta
app.use(StartMiddleware);
// manejador de logs
app.use(LoggingHandlerMiddleware);
```

**Mini-ejercicio.** En `test/unit/RateLimitMiddleware.test.ts` busca qué recibe un cliente que pasa el límite. Luego mueve (mentalmente) el límite de peticiones *después* de `StartMiddleware`: ¿qué cambia para los atacantes anónimos?

## Registry (registro)

**Qué es.** Un mapa donde las partes se registran solas y otras las buscan.

**Dónde está.**
- Módulos: `tenshi/modules/ModuleRegistry.ts` (`moduleRegistry`), que llena `src/appModules.ts`.
- Rutas (para el contrato): `tenshi/openapi/RouteRegistry.ts` (`routeRegistry`).
- Prompts: `tenshi/ai/prompts/PromptRegistry.ts` (`prompts.get(key)`).
- Guardrails (barreras de seguridad): `tenshi/ai/guardrails/Guardrails.ts` (`registerGuardrail`).
- Tipos de trabajo: `tenshi/queue/JobQueue.ts` (`register(type, handler)`).
- Propósitos de pago: `tenshi/payments/PaymentPurposes.ts` (`registerPaymentPurpose`).

**Por qué.** El framework queda cerrado y la aplicación lo extiende: un guardrail, un tipo de trabajo o un módulo nuevo es un registro, no una edición de Tenshi. Los nombres son únicos, y registrar de nuevo el mismo nombre reemplaza la entrada anterior, así que registrar dos veces no hace daño.

**Alternativa descartada.** Listas escritas a mano dentro del framework (cada aplicación tendría que editarlas) o escanear el sistema de archivos (lento, implícito y difícil de probar).

```ts
// tenshi/queue/JobQueue.ts
/** Registra (o reemplaza) el manejador de [type]. Es seguro llamarlo otra vez con el mismo type. */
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

**Mini-ejercicio.** Ejecuta `npx jest test/unit/ModuleRegistry.test.ts --coverage=false`. Busca la prueba que demuestra que un módulo apagado deja de tomar sus tipos de trabajo (`the job types of a module that is off are not taken by the worker (they wait)`).

## Outbox

**Qué es.** Escribir el "mensaje por enviar" en la misma transacción de base de datos que el cambio de negocio, y dejar que otro proceso lo entregue. Elimina la ventana en la que los datos se guardan pero el mensaje se pierde.

**Dónde está en Tenshi.** Las piezas existen, el patrón completo no.
- Existe: la cola durable (`tenshi/queue/JobQueue.ts`, tabla `jobs`, reintentos, «lease» (reserva con tiempo límite), idempotency keys (llaves de idempotencia)) y `EnqueueOptions.manager`, que permite escribir un trabajo **dentro** de una transacción en curso.
- No está completo: `eventBus.onDurable` (`tenshi/events/EventBus.ts`) pone el trabajo en cola cuando se publica el evento, que dentro de una transacción es **después del commit**. Si el proceso muere entre el commit y el encolado, se pierde ese evento.
- **Planeado para la 2.1:** un outbox transaccional para eventos (la fila del evento se escribe en la misma transacción y un relevo la pasa a la cola).

**Por qué importa.** Hoy tienes entrega "al menos una vez" *después* de que el trabajo existe, y se exige que los manejadores sean idempotentes. El trabajo que nunca debe perderse en el mismo instante que un pago debe llamar a `jobQueue.enqueue(..., { manager })` dentro de su propia transacción.

**Alternativa descartada para la 2.0.** Transacciones distribuidas o un broker de mensajes (Kafka, RabbitMQ): demasiado pesado para un framework que corre sobre una sola base de datos.

```ts
// tenshi/queue/JobQueue.ts (EnqueueOptions)
/** La misma llave dos veces da el mismo trabajo (se crea una sola vez) */
idempotencyKey?: string | null;
/** El manager de una transacción en curso: el trabajo se escribe dentro de ella */
manager?: EntityManager | null;
```

**Mini-ejercicio.** Lee `writes the event as a job of type event:<name> and runs the handler from the job` en `test/unit/QueueBasics.test.ts`, y explica en dos frases por qué `onDurable` necesita un manejador idempotente.

## Circuit Breaker (cortacircuitos)

**Qué es.** Después de N fallos seguidos, dejar de llamar a un servicio que falla durante un tiempo ("abrir" el circuito), para fallar rápido y darle tiempo de recuperarse.

**Dónde está en Tenshi.** **Ausente como patrón; planeado para la 2.1.** Lo que existe hoy alrededor de los fallos de proveedores:
- reintentos acotados con espera creciente («backoff» exponencial) y un límite de concurrencia en `tenshi/ai/http/AIHttpClient.ts` (`AI.MAX_RETRIES`, `AI.RETRY_BASE_DELAY_MS`, `AI.MAX_CONCURRENCY`);
- `tenshi/ai/providers/FallbackProvider.ts`: cuando el principal está caído (timeout, 429, 5xx después de sus reintentos) responde un segundo proveedor;
- el estado de pago `unknown` más el trabajo de conciliación, que nunca adivinan sobre un pago;
- reintentos de trabajos con backoff y un estado "dead" en la cola.

**Por qué todavía no está.** Los reintentos y el respaldo cubren los casos comunes; un cortacircuitos agrega estado compartido entre procesos que hay que diseñar junto con la capa de caché.

```ts
// tenshi/ai/providers/FallbackProvider.ts
/*
    Un proveedor hecho de dos: el principal responde, y cuando está caído (inalcanzable, timeout, 429 o
    5xx después de sus reintentos) responde en su lugar el de respaldo (AI.FALLBACK_PROFILE).
*/
export class FallbackProvider implements IAIProvider {
```

**Mini-ejercicio.** Dibuja dónde estaría un cortacircuitos (pista: alrededor de `AIHttpClient`) y qué estado necesita compartir entre los procesos de un clúster.

---

## Tabla resumen

| Patrón | Archivo principal | Estado |
|---|---|---|
| Adapter | `tenshi/ai/providers/IAIProvider.ts` | en uso |
| Factory | `tenshi/payments/PaymentProviderFactory.ts` | en uso |
| Strategy | `tenshi/services/EmailServices/EmailService.ts` | en uso |
| Builder | `tenshi/generics/RequestHandler/RequestHandlerBuilder.ts` | en uso |
| Singleton | `tenshi/config/ConfigManager.ts` | en uso |
| Repository | `tenshi/generics/Repository/GenericRepository.ts` | en uso |
| Unit of Work | `tenshi/persistance/Transaction.ts` | en uso |
| Observer | `tenshi/events/EventBus.ts` | en uso |
| State Machine | `tenshi/payments/PaymentStateMachine.ts` | en uso |
| Chain of Responsibility | `tenshi/app/App.ts` + `tenshi/middlewares/` | en uso |
| Registry | `tenshi/modules/ModuleRegistry.ts` y otros | en uso |
| Outbox | `tenshi/queue/JobQueue.ts` (opción `manager`) | parcial; outbox de eventos planeado para la 2.1 |
| Circuit Breaker | ninguno | planeado para la 2.1 |
