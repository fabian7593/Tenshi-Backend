# Convenciones de Tenshi

> English: [docs/en/CONVENTIONS.md](../en/CONVENTIONS.md)

Reglas cortas, con un ejemplo real de cada una. Un test de convenciones (`test/unit/Conventions.test.ts`) y ESLint (`npm run lint`) revisan las que una máquina puede revisar.

## Contenido
1. [Capas](#1-capas) · 2. [Carpeta del módulo](#2-carpeta-del-módulo) · 3. [Rutas](#3-rutas) · 4. [Nombres](#4-nombres) · 5. [Errores](#5-errores-un-solo-patrón) · 6. [Respuestas](#6-respuestas) · 7. [Comentarios](#7-comentarios) · 8. [Pruebas](#8-pruebas) · 9. [Imports](#9-imports-y-capas-del-repositorio) · 10. [Qué revisa la máquina](#10-qué-revisa-la-máquina) · 11. [Qué significa «terminado»](#11-qué-significa-terminado)

Por qué existen estas reglas: mira [PATTERNS](PATTERNS.md), [SOLID](SOLID.md) y las [decisiones](adr/README.md). Para contribuir, lee [CONTRIBUTING](../../CONTRIBUTING.md).

## 1. Capas

```
routes (GenericRoutes) -> controller -> service -> repository (GenericRepository) -> adapter
```

- Las **rutas** construyen primero el `RequestHandlerBuilder` (antes de hacer cualquier trabajo) y llaman al controlador. Una ruta de protocolo que no usa el builder se envuelve con `noProbe()`.
- El **controlador** (`GenericController` / `ActionController`) es delgado: lee la petición, llama al servicio y responde. Nunca escribe SQL ni reglas de negocio.
- El **servicio** contiene las reglas de negocio y las transacciones (`withTransaction`, `.transactional()`).
- El **repositorio** es la única capa que toca la base de datos. Una consulta directa (raw) va en un método de un repositorio.
- El **adaptador** («Adapter») habla con algo externo (un motor de base de datos, un proveedor de pagos, un transporte de correo) detrás de una interfaz, elegido por una fábrica («Factory»).

```ts
// controlador: delgado
async cancel(reqHandler: RequestHandler) {
    return this.run(reqHandler, ConstFunctions.UPDATE, async ({ viewer, httpExec }) => {
        const payment = await this.payments.cancel(viewer, idOf(reqHandler));   // la regla está en el servicio
        return httpExec.successAction(paymentToResponse(payment), ConstHTTPRequest.UPDATE_SUCCESS);
    });
}
```

## 2. Carpeta del módulo

```
<module>/{routers,controllers,services,repositories,dtos,validations,privacy,reports,schedules,utils}
<module>/<Name>Module.ts          defineModule(...)
```

Una carpeta que quedaría vacía no se crea. `reports` tiene las tablas que el módulo abre a los reportes, y `schedules` lo que una persona puede programar de él. `utils` es solo para ayudantes pequeños, como la tabla de estados de error del módulo.

```ts
export const ordersModule = defineModule({
    name: "orders",
    routes: () => [new OrderRoutes()],
    permissions: [{ module: "ORDER", actions: ["CREATE", "GET_ALL"] }],
    auditedActions: ["order.created", "order.canceled"],
});
```

## 3. Rutas

- El CRUD genérico es `/<entity>/get`, `/get_all`, `/add`, `/edit`, `/delete` (igual que en la 1.x).
- Una acción de dominio va en estilo REST: `/<resource>/:id/<action>` (`POST /payments/:id/refund`).
- Todo lo del usuario actual vive bajo `/me/...` (`GET /me/preferences`).
- Una ruta que ya existe nunca se renombra.
- Las rutas se escriben como las lee Express 5:
  - un comodín lleva nombre: `/files/*path` (uno o más segmentos; `req.params.path` es la lista de segmentos) o `/files{/*path}` (también `/files` solo);
  - una parte opcional va entre llaves: `/reports{/:year}` (no `/:year?`);
  - `?`, `+`, `*` sin nombre, `(`, `)`, `[` y `]` no son sintaxis de rutas: una ruta no lleva expresiones regulares, el valor se revisa en una validación.

```ts
// GET /files/a/b.txt: req.params.path es ["a", "b.txt"]
this.router.get(`${this.getRouterName()}/files/*path`, (req: Request, res: Response) =>
    controller().file(this.handler(req, res, "getFile")));
```

## 4. Nombres

| Qué | Regla | Ejemplo |
|---|---|---|
| Permiso | `module.action`, en minúsculas, palabras separadas por `_` | `payment.get_all`, `report.sales` |
| Permiso de pantalla | `ui.*` | `ui.dashboard` |
| Evento | `module.action_in_the_past` | `role.created`, `payment.refunded` |
| Acción auditada | el mismo nombre que el evento | `order.canceled` |
| Clave de configuración | `UPPER_CASE_WITH_UNDERSCORES` | `UPLOADS.SIGNED_URL_MINUTES` |
| Clave de `messages.json` | `UPPER_CASE_WITH_UNDERSCORES`, y se usa | `ROLE_NOT_FOUND` |
| Tabla y columna | `snake_case` | `user_notifications.created_date` |
| Clase y archivo | `PascalCase`, una clase por archivo | `OrderService.ts` |

Toda tabla tiene `created_date`, `updated_date` e `is_deleted`.

## 5. Errores: un solo patrón

Un servicio rechaza con un **error de regla** («rule error»): una subclase de `RuleError` con un `code` y un mensaje seguro para mostrar (dice qué cambiar; nunca lleva llaves, SQL ni la respuesta de un proveedor).

```ts
export class RoleRuleError extends RuleError<"not_found" | "last_owner"> {}
throw new RoleRuleError("last_owner", "An organization needs at least one owner");
```

El módulo declara **una tabla** de `code -> estado HTTP`; el **único ayudante** `answerRuleError` (`tenshi/errors/answerRuleError.ts`) la aplica. Los controladores no escriben su propio `answer<X>Error`.

```ts
export const ROLE_RULES: RuleTable = {
    errorClass: RoleRuleError,
    codes: { not_found: ConstStatusJson.NOT_FOUND, last_owner: ConstStatusJson.CONFLICT },
    otherwise: ConstStatusJson.VALIDATIONS,
};

protected answerError(reqHandler: RequestHandler, error: unknown) {
    return this.answerRules(reqHandler, error, ROLE_RULES);   // cualquier otra cosa: un error general (500 + referencia)
}
```

Una entrada también puede nombrar un texto de `messages.json` (`{ status, key }`), pedir una línea de log en el servidor (`log: true`) o ser una función.

**El texto es para desarrolladores, el código es el contrato (2.1j).** `info` y `message` van **solo en inglés** (la API ya no los traduce): un front end lee los códigos estables y escribe su propio texto en el idioma que quiera ([ADR 0022](adr/0022-english-api-with-stable-codes.md)).

- `data.reason`: el código de la regla que dijo que no (`last_owner`, `seats_limit`, `organization_limit`...). Todo rechazo que una pantalla deba distinguir lo trae.
- `data.errors`: un `{ field, code, params? }` por campo incorrecto. `field` es el nombre del contrato (el que mandó el cliente); `code` es uno de `required`, `invalid`, `too_long`, `too_short`, `not_found`, `out_of_range`, `format`, `duplicate`; `params` lleva los números (`{ max: 150 }`). Un solo helper los arma (`tenshi/errors/FieldErrors.ts`: `fieldError`, `requiredFields`, `invalidFactory`) y `RuleError.withFields(...)` los lleva hasta `answerRuleError`.
- Un error de la base de datos nunca llega al cliente como código del motor: un duplicado es `409` con `errors: [{ field, code: "duplicate" }]` (o `reason: "conflict"`), un valor muy largo o nulo es `400`, una referencia rota es `reason: "invalid_reference"` y lo demás es un error general con una referencia. Nunca un stack, SQL ni errno (`tenshi/errors/DatabaseErrorCodes.ts`).
- El único texto escrito **para personas** es el que el backend entrega por sí mismo: correos, recibos, avisos, la página para darse de baja y los nombres de los permisos. Nunca se escribe en el código: vive en un archivo JSON por idioma (`tenshi/data/json/i18n/`, `tenshi/data/json/emailMessages/`), se lee con `translate(language, area, key, variables)` y existe en los cinco idiomas, con las mismas claves y variables (si no, una prueba falla). Las fechas, los montos y los números pasan por `formatDate`, `formatMoney` y `formatNumber`. El idioma siempre es el de la persona: `languageOfUser(userId)`. Mira [Idiomas](modules/i18n.md) y el [glosario de traducción](i18n-glossary.md).

## 6. Respuestas

Toda respuesta pasa por `HttpAction`, con la forma y los códigos de `statusResponse.json`. Una página de resultados usa `structPagination`.

```ts
return httpExec.successAction(data, ConstHTTPRequest.GET_ALL_SUCCESS);
return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
```

## 7. Comentarios

Todo archivo empieza con un comentario de bloque (después de sus imports) en inglés que dice **qué hace el archivo y por qué**. Toda función pública tiene un JSDoc de una línea. Escribe pensando en un desarrollador junior.

```ts
/*
    answerRuleError: the one place where a rule error becomes an HTTP answer.
*/

/** Whether [actor] may manage a role of [level]. */
export function canManageLevel(actor: RoleActor, level: number): boolean { ... }
```

## 8. Pruebas

- **Unit**: sin base de datos, con fakes (`<Something>.test.ts` en `test/unit`).
- **Integration**: con la base de datos (`test/integration`).
- **E2E**: por HTTP (`<Something>.e2e.test.ts` en `test/e2e`).
- Los datos de prueba llevan un prefijo único por ejecución y se borran en `afterAll`. Nunca borres, vacíes ni recrees una base de datos.
- Las suites que usan la base de datos corren con `--runInBand`.
- Todo módulo tiene una prueba unit y una de integración o e2e (la tabla de `Conventions.test.ts`).

## 9. Imports y capas del repositorio

- Los imports usan los alias (`@TenshiJS/...`, `@modules/...`), nunca una ruta relativa. Las únicas excepciones son los puntos de entrada cuya primera línea registra los alias.
- `tenshi/` es el framework y nunca importa de `src/`; `src/` es solo la aplicación.

## 10. Qué revisa la máquina

- `npm run lint`: sin variables ni imports sin usar, `prefer-const`, `no-var`, sin imports relativos en `tenshi/` ni `src/`, nada de `src/` importado desde `tenshi/`. A propósito no hay formateador.
- `Conventions.test.ts`: todo módulo tiene su `defineModule`, permisos y pruebas; los permisos y eventos se llaman `module.action`; toda clave de `messages.json` se usa y toda clave nombrada existe; todo archivo de `tenshi/` tiene su comentario de cabecera; ningún módulo escribe su propio `answer<X>Error`; un módulo solo tiene las carpetas estándar.
- `OpenApi.e2e.test.ts`: toda ruta construye primero su handler o está marcada con `noProbe()`.

## 11. Qué significa «terminado»

- **Documentado mientras se construye.** Un cambio está terminado solo cuando `docs/en` y `docs/es` (qué hace, cómo se configura, un ejemplo), el `CHANGELOG.md` y el mapa (`npm run tenshi map`) dicen qué cambió, con el detalle de un tutorial. Los docs deben bastar por sí solos: de ellos salen el sitio público de Tenshi y sus videotutoriales, hechos por personas y por agentes de IA.
- **Una plantilla, configurada por proyecto.** Los módulos, la tenencia (`single` o `multi`), los tipos de SaaS, los pagos y la IA se eligen al empezar un proyecto y pueden cambiar después; muchos proyectos son un SaaS normal sin empresas ([Formas del producto](PRODUCT-SHAPES.md)). Cada función dice cómo se enciende y se apaga y cómo se comporta en cada modo.
- **Tenshi 2.1 es la primera versión pública de 2.x.** No hay usuarios de 2.0: no se deja código, opción ni valor por defecto solo por compatibilidad con 2.0, ni se escribe «un cliente 2.0 sigue funcionando». Lo que sirve a proyectos que vienen de 1.x se queda (en el código, «before 2.0» quiere decir 1.x). El historial de `CHANGELOG.md` y `UPGRADING.md` se queda como está; los docs de los módulos describen cómo funcionan las cosas hoy.
- **Código claro antes que ingenioso.** Patrones de diseño conocidos, una arquitectura clara y las estructuras de datos correctas, escrito para que un desarrollador junior lo lea y lo depure: funciones pequeñas con nombres que dicen qué hacen y comentarios que dicen por qué.

---
**Anterior:** [SOLID](SOLID.md) · **Siguiente:** [Configuración](CONFIGURATION.md) · **Índice:** [Índice de la documentación](README.md)
