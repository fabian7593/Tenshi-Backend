# 0022. La API habla inglés, con códigos estables que el cliente traduce

> English: [docs/en/adr/0022-english-api-with-stable-codes.md](../../en/adr/0022-english-api-with-stable-codes.md)

**Estado:** aceptada

## Contexto

La API había empezado a traducir sus mensajes (`info`) según el encabezado `Accept-Language`, y algunos errores llevaban nombres técnicos: una columna, un campo interno, el número de un error del motor. Un texto escrito para un desarrollador terminaba frente a una persona, y mostraba detalles internos. Las APIs públicas grandes devuelven un **código estable que lee un programa** más un mensaje en inglés para desarrolladores; el cliente elige las palabras que ven sus usuarios.

## Decisión

- **`info` es solo en inglés y para desarrolladores.** Los mensajes de la API no se traducen (no hay archivo de mensajes en español). `Accept-Language` solo se usa para lo que el backend mismo entrega a una persona: correos, notificaciones y los nombres de los permisos.
- **Todo error al que un cliente debe reaccionar lleva un código estable:**
  - `data.reason` para una regla que dijo que no (`seats_limit`, `custom_roles_disabled`, `last_owner`...);
  - `data.errors: [{ field, code, params? }]` para la validación, con una lista cerrada de códigos: `required`, `invalid`, `too_long`, `too_short`, `not_found`, `out_of_range`, `format`, `duplicate`. `params` lleva los datos que el cliente pone en su texto (`{ max: 150 }`), nunca un secreto.
- Un solo ayudante los construye (`tenshi/errors/FieldErrors.ts`); nada más arma la lista.
- **Un error de la base de datos nunca llega tal cual al cliente.** Se traduce a nuestros códigos (`duplicate`, `too_long`, `required`, `invalid_reference`, `conflict`), y un campo se nombra solo cuando el cliente lo envió. Cualquier otra cosa es un `500` genérico con una referencia de error; el texto técnico va solo al log.
- La web, y cualquier cliente, mantiene una tabla código → texto por idioma. Nunca muestra `info` ni el nombre de un campo a una persona.

## Alternativas consideradas

- **Traducir `info` en el backend** (lo que hizo 2.1i para el español). Todos los clientes reciben la misma redacción, el backend tiene que traer todos los idiomas, y los logs y los tickets de soporte mezclan idiomas.
- **RFC 9457 (`application/problem+json`).** Un buen estándar; Tenshi conserva su sobre `{ status, info, data }` por compatibilidad con 1.x, y `data.reason` / `data.errors` cumplen el papel de `type` y de la lista de errores. Se puede ofrecer más adelante como un segundo formato.
- **Solo texto libre.** Los clientes tendrían que interpretar frases en inglés, y cualquier cambio de redacción los rompería.

## Consecuencias

- Un código nuevo es parte del contrato: necesita una entrada en la tabla del cliente, y cambiarle el nombre es un cambio incompatible (los mensajes se pueden reescribir libremente).
- El cliente es responsable de las palabras que lee una persona, en cada idioma que soporta.
- Mejora la seguridad: ninguna columna, tabla, número del motor ni traza sale del servidor.

## Guías y pruebas relacionadas

- [Convenciones](../CONVENTIONS.md) (errores), [Roles y permisos](../modules/roles-and-permissions.md), [Multi-tenant](../modules/multi-tenant.md)
- `test/unit/FieldErrors.test.ts`, `test/unit/DatabaseErrorCodes.test.ts`, `test/unit/HttpAction.test.ts`, `test/unit/MessagesConsistency.test.ts`
