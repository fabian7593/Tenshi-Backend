# 0007. HTTP 402 cuando no alcanzan los créditos

> English: [docs/en/adr/0007-402-insufficient-credits.md](../../en/adr/0007-402-insufficient-credits.md)

**Estado:** aceptada

## Contexto

Cuando se acaban los créditos de IA de un usuario (o de una organización), la API debe decirlo de una forma que el cliente pueda aprovechar. Los candidatos eran 403, 409, 429 y 402.

## Decisión

Responder **402 Payment Required** (`AICreditsError`, código de error `insufficient_credits`).

- Significa «esto se resuelve pagando o esperando»: comprar un paquete, cambiar de plan o esperar al siguiente periodo. El cliente muestra una pantalla de «comprar créditos».
- **409** se queda para los conflictos de estado (llave de idempotencia reutilizada, vender algo que no se puede editar, un ajuste por debajo de cero).
- **403** se queda para «no tienes permiso para hacer esto», sin importar cuánto pagues.
- **429** se queda para los límites de peticiones («rate limit», vuelve a intentar en unos segundos).
- Las llamadas sin dueño (sin usuario ni organización) son llamadas del sistema y no gastan créditos. En modo multi-tenant (varias organizaciones), una llamada fuera de toda organización falla cerrado (403 `TENANT_REQUIRED`).
- En las ejecuciones largas de agente, quedarse sin créditos (o llegar al porcentaje de pausa de un plan) no hace fallar la ejecución: la **pausa**, para que el usuario compre y continúe ([ADR 0011](0011-resumable-agent-runs.md)).

## Alternativas consideradas

- **403 Forbidden.** Mezcla autorización con facturación; el cliente no puede distinguirlas.
- **429 Too Many Requests.** Sugiere «reintenta pronto», lo cual es falso.
- **409 Conflict.** Es una lectura válida, pero oculta lo único que el cliente debe hacer: pagar.

## Consecuencias

- Los clientes deben manejar el 402 en todas las rutas de IA (y en las herramientas MCP que usan IA).
- Cuando el módulo de créditos está activo, toda llamada de IA con usuario u organización necesita créditos, así que una actualización debe otorgar créditos primero.
- El 402 lo usan pocas APIs, por eso necesita una línea en la documentación de la API (el documento OpenAPI lo lista como una respuesta de componente).

## Guías y pruebas relacionadas

- [Créditos de IA](../modules/credits.md), [IA y agentes](../modules/ai-and-agents.md), [Capas y una petición](../core/request-lifecycle.md)
- `test/unit/Credits.test.ts`, `test/e2e/Credits.e2e.test.ts`, `test/e2e/CreditsMulti.e2e.test.ts`
