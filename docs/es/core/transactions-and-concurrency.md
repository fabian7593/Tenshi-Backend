# Transacciones y concurrencia

> **Módulos cubiertos:** `core`
> **Nivel:** avanzado  ·  **Tiempo de lectura:** 14 min
> English: [original](../../en/core/transactions-and-concurrency.md)

## Contenido

- [1. Qué es y para qué sirve](#1-qué-es-y-para-qué-sirve)
- [2. Un ejemplo pequeño y completo](#2-un-ejemplo-pequeño-y-completo)
- [3. Cómo funciona por dentro](#3-cómo-funciona-por-dentro)
- [4. Por qué se hizo así](#4-por-qué-se-hizo-así)
- [5. Qué protege](#5-qué-protege)
- [6. Estudia las pruebas](#6-estudia-las-pruebas)
- [7. Para entrevistas](#7-para-entrevistas)
- [8. Pruébalo tú](#8-pruébalo-tú)

## 1. Qué es y para qué sirve

Una transacción hace que varias escrituras en la base de datos ocurran juntas o no ocurran. Tenshi te da dos formas de abrir una: `withTransaction(...)` en código y `.transactional()` en una ruta.

Dentro de una transacción cada repositorio se une a ella solo (la transacción es «ambiental»), así que no pasas una conexión de un lado a otro. Cuando dos peticiones pelean por la misma fila, Tenshi te da bloqueos (`FOR UPDATE`), un reintento después de un deadlock (bloqueo mutuo) y llaves de idempotencia (idempotency keys), para que un doble clic o un reintento no pueda cobrar ni canjear dos veces.

## 2. Un ejemplo pequeño y completo

Una ruta que escribe dos filas. Si la ruta responde un error, las dos filas deben desaparecer. Esta es la ruta real que usan las pruebas del proyecto (`test/e2e/Transactional.e2e.test.ts`); la única palabra nueva es `.transactional()`.

```ts
// Ruta: el builder se crea ANTES de cualquier trabajo, y se marca como transaccional
this.router.post('/tx-test/create', (req: Request, res: Response) =>
    controller.create(new RequestHandlerBuilder(res, req).setMethod('txTest').transactional().build()));

// Acción del controller: dos inserts, luego una decisión
return this.run(reqHandler, null, async ({ httpExec }) => {
    const items = new GenericRepository(TestItem);
    await items.add({ code: `${body.code}-1`, name: 'one' });   // se une a la transacción solo
    await items.add({ code: `${body.code}-2`, name: 'two' });
    if (body.fail === 'answer') return httpExec.dynamicError(ConstStatusJson.VALIDATIONS, 'INVALID_BODY_REQUEST');
    return httpExec.successAction({ created: 2 }, 'INSERT_SUCCESS');
});
```

**Paso 1, todo sale bien:**

```bash
curl -X POST http://localhost:3000/tx-test/create \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "code": "order-1" }'
```

```json
{
  "status": {
    "id": 1,
    "message": "Success",
    "http_code": 200
  },
  "data": {
    "created": 2
  },
  "info": "Insert Entry Successful"
}
```

| Campo | Significado |
|---|---|
| `status.http_code` | El código HTTP. Aquí `200`, y el cliente lo recibe solo **después** del commit. |
| `data.created` | Lo que devolvió la acción: se guardaron dos filas. |
| `info` | El texto de la clave de mensaje `INSERT_SUCCESS` (`messages.json`). |

**Paso 2, la ruta responde un error después de escribir las dos filas** (`"fail": "answer"`):

```json
{
  "status": {
    "id": 6,
    "message": "Validations Error",
    "http_code": 400
  },
  "data": null,
  "info": "Invalid Body Request"
}
```

El cliente ve un 400. En la base de datos, las dos filas ya no están: contamos las filas con el código de esa petición justo después de la respuesta y encontramos **0**. Sin `.transactional()` las dos filas se quedarían.

## 3. Cómo funciona por dentro

**Las piezas**

| Pieza | Archivo | Qué hace |
|---|---|---|
| `withTransaction(work)` | `tenshi/persistance/Transaction.ts` | Abre una transacción, ejecuta `work(manager)`, confirma (commit) o revierte (rollback). |
| El scope ambiental | `tenshi/persistance/TransactionScope.ts` | Guarda la transacción abierta en `AsyncLocalStorage`, así que la sigue en cada `await`. |
| `.transactional()` | `tenshi/generics/RequestHandler/RequestTransaction.ts` | Envuelve una ruta completa en `withTransaction` y guarda la respuesta hasta el final. |
| `GenericRepository` | `tenshi/generics/Repository/GenericRepository.ts` | Usa la transacción ambiental en todos sus métodos genéricos. `withManager(manager)` lo dice de forma explícita. |

**Qué pasa en una ruta transaccional**

```mermaid
sequenceDiagram
    participant C as Cliente
    participant R as Ruta (.transactional)
    participant T as withTransaction
    participant D as Base de datos
    C->>R: POST /tx-test/create
    R->>T: ejecuta la acción del controller
    T->>D: BEGIN
    R->>D: INSERT fila 1 (ambiental)
    R->>D: INSERT fila 2 (ambiental)
    Note over R: la respuesta (json) se GUARDA, no se envía
    alt status < 400
        T->>D: COMMIT
        T-->>C: envía la respuesta guardada
    else status >= 400 o excepción
        T->>D: ROLLBACK
        T-->>C: envía el error
    end
```

1. Primero se crea el builder. `.transactional()` guarda las opciones (`retries`) en el handler.
2. `runRequestTransaction` reemplaza `res.json`, `res.send` y `res.end` por versiones que solo **guardan** la respuesta.
3. El trabajo corre dentro de `withTransaction`. Si el status es 400 o más, lanza un error privado, así que la transacción hace rollback. Luego se envía la respuesta de error que se había guardado.
4. Si el status es de éxito, la transacción hace commit **primero**, y después el cliente recibe la respuesta: nunca un `200` por algo que no se guardó.
5. Solo las respuestas JSON funcionan así. Una ruta que envía un archivo en streaming no debe ser transaccional.

**Savepoints (puntos de guardado).** Un `withTransaction` dentro de otro no abre una segunda transacción: abre un `SAVEPOINT` de la externa. Si el trabajo interno lanza una excepción, solo se deshacen sus escrituras. El trabajo externo puede capturar el error y seguir.

```ts
await withTransaction(async () => {
    await orders.add(order);
    try {
        await withTransaction(async () => { await coupons.redeem(order); });   // SAVEPOINT
    } catch {
        // el cupón falló: sus escrituras se deshacen, el pedido se queda
    }
});
```

**Los eventos esperan al commit.** `eventBus.publish(...)` dentro de una transacción se guarda en `scope.afterCommit`. Corre después del commit, fuera de la transacción, y se descarta en un rollback (también en el rollback de un savepoint). Nadie se entera de un cambio que nunca ocurrió. La caché UDC usa el mismo gancho (`runAfterCommit` en `tenshi/builtin/udc/repositories/UdcRepository.ts`) para olvidar sus listas solo después del commit.

**Reintento por deadlock.** Un deadlock (error 1213 de MariaDB) o un tiempo de espera agotado de un bloqueo (1205), o sus iguales en PostgreSQL y SQL Server, hace que Tenshi vuelva a ejecutar **toda** la transacción más externa, después de una pausa corta y aleatoria:

| Clave | Por defecto | Significado |
|---|---|---|
| `DB.TRANSACTION_RETRIES` | `2` | Intentos extra después de un conflicto de bloqueo (máximo 10). |
| `DB.TRANSACTION_RETRY_DELAY_MS` | `50` | Pausa base; crece con cada intento y tiene algo de aleatoriedad. |

Las dos claves se aplican sin reiniciar (recarga en caliente, mira [Plataforma](../modules/platform.md)). Mira [CONFIGURATION](../CONFIGURATION.md). Después de un conflicto solo se ejecutan sentencias `ROLLBACK`: el servidor ya deshizo la transacción, y una sentencia posterior se guardaría por su cuenta. Si tu trabajo captura el error de bloqueo y sigue, Tenshi igual reintenta, porque no se puede confiar en las escrituras. Cuando fallan todos los intentos recibes un `TransactionConflictError` (la ruta responde el error general). Como el trabajo puede ejecutarse dos veces, **mantenlo libre de emails y de llamadas HTTP**.

**Bloqueo pesimista, `FOR UPDATE`.** Para «revisar un contador y luego cambiarlo» bloqueas primero la fila. El canje de cupones es el modelo (`tenshi/billing/CouponService.ts`):

```ts
return await withTransaction(async (manager) => {
    const rows = await manager.query("SELECT * FROM coupons WHERE code = ? AND is_deleted = 0 FOR UPDATE", [code]);
    // ...revisa max_redemptions con la fila BLOQUEADA...
    await manager.query("UPDATE coupons SET redeemed_count = redeemed_count + 1 WHERE id = ?", [coupon.id]);
});
```

Con 10 peticiones al mismo tiempo y 3 cupos, entran exactamente 3. Las otras 7 esperan el bloqueo, luego leen el nuevo `redeemed_count` y se rechazan.

**Idempotencia.** Un reintento del cliente no debe repetir el trabajo ([idempotencia](../GLOSSARY.md#idempotency)). Los pagos y los reembolsos exigen un encabezado `Idempotency-Key` (400 sin él). El servidor guarda un hash de lo que envió el cliente. La misma llave con el mismo cuerpo da el primer resultado; la misma llave con otro cuerpo da **422**. Un índice único sobre la llave resuelve dos peticiones al mismo tiempo: la que pierde captura el error de llave duplicada y responde el primer canje.

**Estilo optimista.** Tenshi no tiene una columna de versión en el repositorio genérico. Donde importa usa un `UPDATE` condicional, que es la misma idea: los tickets de un solo uso del módulo auth se consumen con `UPDATE ... WHERE used_at IS NULL AND expires_at > ?` y el código comprueba que cambió exactamente una fila. Dos peticiones con el mismo ticket: una gana, la otra ve cero filas.

**Contexto de tenant en los jobs.** En modo [multi-tenant](../modules/multi-tenant.md) (varias organizaciones), una consulta de una entidad de tenant sin organización falla cerrado («fail closed», `TenantRequiredError`, un 403). Una petición tiene su organización por el token. Un job no tiene petición, así que debe decirla:

```ts
// simplificado del job programado de suscripciones (tenshi/billing/SubscriptionService.ts)
await withoutTenant("find the due subscriptions of every organization", async () => {
    for (const due of await repository.periodEndedBefore(["trialing", "active"], now)) {
        await runWithTenant(due.tenant_id ?? null, () => periodEnded(due));   // actúa como esa organización
    }
});
```

`withoutTenant(reason, work)` necesita una razón escrita; dentro de una petición escribe el evento de seguridad `tenant.bypassed`. `runWithTenant(id, work)` actúa sobre una sola organización. Ambos también usan `AsyncLocalStorage`, igual que la transacción. Se combinan con `withTransaction` en cualquier orden (`runWithTenant(id, () => withTransaction(...))` es lo que hace el job de suscripciones).

## 4. Por qué se hizo así

- **Decisión:** la transacción es ambiental, guardada en `AsyncLocalStorage`, en vez de pasar un `EntityManager` a cada función. Mira el [ADR 0009](../adr/0009-ambient-transactions-and-savepoints.md).
- **Alternativa descartada:** pasar `manager` como parámetro en todas partes (el estilo de muchos tutoriales de TypeORM). Es explícito, pero un parámetro olvidado escribe fuera de la transacción sin ningún error, y cada método genérico necesitaría un argumento nuevo.
- **Costo aceptado:** es «magia»: quien lee debe saber que `new GenericRepository(X).add(...)` puede estar dentro de una transacción. Reducimos la sorpresa con `withManager(manager)` (la forma explícita), con la documentación al inicio de los dos archivos y con la regla de que **los logs se escriben fuera a propósito, cuando la transacción termina**, para que el log de un error sobreviva al rollback.
- **¿Por qué reintentar toda la transacción?** Después de un deadlock el servidor ya la deshizo. Reintentar una sola sentencia correría fuera de la transacción. El precio: el trabajo debe ser seguro de ejecutar dos veces.
- **¿Por qué `FOR UPDATE` y no una columna de versión?** El CRUD genérico no tiene un campo `version`, y los contadores (cupones, créditos, reembolsos) necesitan que la lectura y la escritura sean una sola decisión. Un bloqueo corto es más simple que reintentos en el cliente. Mira también el [ADR 0005](../adr/0005-mandatory-idempotency-key.md) sobre la idempotency key.

## 5. Qué protege

- **Datos guardados a medias:** un registro con sus consentimientos, un cambio de rol con el cierre de sesiones, un reembolso con su pago: todo o nada.
- **Un éxito que no se guardó:** el cliente recibe `200` solo después del commit.
- **Doble gasto:** `FOR UPDATE` más idempotencia. 10 pagos idénticos al mismo tiempo dan 1 pago. 10 reembolsos del monto completo, con llaves distintas, dan 1 reembolso.
- **Eventos fantasma:** los webhooks, las filas de auditoría y las notificaciones no se publican por un rollback.
- **Tiempos de espera de bloqueos bajo carga:** el reintento acotado (2 por defecto) esconde la mayoría de los deadlocks sin repetir para siempre.
- **Errores entre organizaciones en los jobs:** `withoutTenant` necesita una razón y `runWithTenant` fija la organización de forma explícita.

Errores comunes que evita, y los que quedan a tu cargo:

| Error | Qué hacer |
|---|---|
| Enviar un email dentro de la transacción | Hazlo después del commit (un suscriptor de eventos o la cola). Un reintento lo enviaría dos veces. |
| Mantener una transacción mientras esperas una llamada HTTP | Llama al proveedor después del commit, como hace el flujo de reembolsos. |
| Leer con `dataSource.query(...)` dentro de una transacción | Le pide al pool una segunda conexión. Cuando todas las conexiones están en transacciones que esperan una más, ninguna termina. Usa el `manager`, un repositorio o `readerInCourse(dataSource).query(...)`, que toma la conexión de la transacción en curso. |
| Bloquear filas en un orden distinto en dos flujos | Bloquea en un orden fijo (las pruebas muestran un deadlock real y su reintento). |
| Una ruta `.transactional()` que envía un archivo en streaming | No la uses: la respuesta se guarda en memoria hasta el final. |

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---|---|
| `test/integration/Transactions.test.ts` | `if the SECOND write fails, the FIRST one is rolled back too, and the error reaches the caller` (la prueba básica de rollback); `a nested call with the outer manager joins the same transaction`; `updateWithChanges answers the row before and after the change`. |
| `test/integration/TransactionScope.test.ts` | `a repository used without the manager joins the transaction in course (and rolls back with it); the logs stay`; `a nested withTransaction is a savepoint`; `the events published inside wait for the commit; on a rollback ... they are dropped`; `two transactions that lock two rows in opposite order (a real deadlock): one is tried again and both finish`; `a lock wait timeout caught by the work still tries the transaction again`. |
| `test/e2e/Transactional.e2e.test.ts` | `an answer with an error rolls back every write of the route (without .transactional() they stay)`; `an exception rolls back too and answers the general error`; `a real lock wait timeout runs the route again; the try that failed leaves nothing`. |
| `test/unit/TransactionsAndPayments.test.ts` | `describe('the transaction in course')` (no necesita base de datos); `knows the errors of deadlocks and lock timeouts of every engine`; `answers 400 without the key and 422 for the same key with another request`. |
| `test/e2e/BillingPlans.e2e.test.ts` | `10 redemptions of a coupon with 3 places at the same moment: exactly 3 enter`. |
| `test/e2e/Payments.e2e.test.ts` | `A1, no double charges: 10 identical requests at the same time give 1 payment, and 10 identical refunds give 1 refund`; `A1, no double refunds: 10 refunds of everything with different keys at the same time refund it once`. |
| `test/integration/PoolInTransactions.test.ts` | Más transacciones que conexiones, todas leyendo los planes y los permisos: todas terminan. |
| `test/integration/SecurityStores.test.ts` | `two requests that use the same ticket at the same time: only one wins` (el `UPDATE` condicional). |
| `test/unit/Tenancy.test.ts` | `runWithTenant keeps it across awaits; requiredTenant fails closed; withoutTenant needs a reason and is audited`. |

## 7. Para entrevistas

**P:** ¿Cuál es la diferencia entre una transacción y un savepoint?
**R:** Una transacción es la unidad completa que confirma o revierte. Un savepoint es una marca dentro de ella: puedes revertir hasta la marca y conservar lo que se escribió antes. En Tenshi un `withTransaction` anidado abre un savepoint, así que una falla interna deshace solo las escrituras internas.

**P:** ¿Cómo evitas vender dos veces el último cupón?
**R:** Bloquea la fila con `SELECT ... FOR UPDATE` dentro de una transacción, revisa `redeemed_count` y luego actualízalo. Las peticiones simultáneas hacen cola en el bloqueo. La prueba de cupones de Tenshi ejecuta 10 canjes para 3 cupos y exactamente 3 tienen éxito.

**P:** ¿Qué es un deadlock y cómo lo maneja Tenshi?
**R:** Dos transacciones tienen cada una un bloqueo que la otra necesita, así que la base de datos mata a una. Tenshi detecta el error 1213 (o 1205, un tiempo de espera de bloqueo), hace rollback, espera un tiempo corto aleatorio y ejecuta toda la transacción otra vez, hasta `DB.TRANSACTION_RETRIES` veces. El trabajo debe ser seguro de ejecutar dos veces, así que nada de emails dentro.

**P:** ¿Qué es la idempotencia y por qué es obligatoria en los pagos?
**R:** Hacer la misma petición dos veces tiene el mismo efecto que hacerla una. Las redes reintentan, los usuarios hacen doble clic. El cliente envía una `Idempotency-Key`; el servidor guarda un hash de la petición. La misma llave y el mismo cuerpo devuelven el primer resultado. La misma llave y otro cuerpo es un 422, porque es un error del lado del cliente.

**P:** ¿Por qué publicar los eventos después del commit?
**R:** Un suscriptor (auditoría, webhook, email) debe ver datos que de verdad existen. Si el evento saliera adentro y luego la transacción hiciera rollback, el mundo exterior sabría de algo que nunca ocurrió. Tenshi guarda los eventos y los descarta en un rollback.

**P:** En una aplicación multi-tenant, ¿cómo sabe un job en segundo plano cuál es la organización?
**R:** No tiene una petición. Usa `withoutTenant("reason", ...)` para listar filas de todas las organizaciones y luego `runWithTenant(row.tenant_id, ...)` para actuar sobre una. Lo normal es fallar cerrado.

## 8. Pruébalo tú

Ejecuta las pruebas unitarias del scope de transacciones (no necesitan base de datos) y mira la regla «los eventos esperan al commit»:

```bash
npx jest test/unit/TransactionsAndPayments.test.ts -t "the transaction in course" --coverage=false
```

Deberías ver pasar 6 pruebas (las otras 5 del archivo se saltan por el filtro), entre ellas `an event published inside a transaction waits for the commit`. Luego, si tienes una base de datos de pruebas configurada (mira [TESTING](../TESTING.md)), ejecuta el deadlock real:

```bash
npx jest test/integration/TransactionScope.test.ts -t "real deadlock" --runInBand --coverage=false
```

Observa que las dos transacciones terminan: una de ellas se ejecutó dos veces. Luego cambia `DB.TRANSACTION_RETRIES` a `0` en una copia de la configuración y piensa qué haría la prueba.

---
**Anterior:** [Roles y permisos](../modules/roles-and-permissions.md) · **Siguiente:** [Multi-tenant (organizaciones)](../modules/multi-tenant.md) · **Índice:** [Índice de la documentación](../README.md)
