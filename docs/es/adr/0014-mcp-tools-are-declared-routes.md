# 0014. Las herramientas MCP son rutas declaradas, sin SDK

> English: [docs/en/adr/0014-mcp-tools-are-declared-routes.md](../../en/adr/0014-mcp-tools-are-declared-routes.md)

**Estado:** aceptada

## Contexto

El Model Context Protocol (MCP) permite que un cliente de IA llame a las herramientas de un servidor. Tenshi ya tiene rutas con permisos, filtro de tenant, créditos, validación y auditoría. Escribir cada herramienta de nuevo como código aparte duplicaría esa lógica y correría el riesgo de saltársela.

## Decisión

- **Una herramienta es una ruta.** Un módulo la declara en `mcpTools` (`name`, `description`, `operation: "POST /ai/chat"`, `permission`, `readOnly`, valores `fixed`). Una llamada ejecuta **esa misma ruta dentro del proceso** con la identidad del token MCP, así que el permiso, el tenant, los créditos, las validaciones, la auditoría y los límites de la ruta se aplican exactamente igual que en REST. El permiso declarado también se comprueba antes (para listar las herramientas y para rechazar dejando una fila de auditoría). Solo se ofrece lo que está declarado.
- **Sin SDK oficial.** La parte del protocolo que Tenshi necesita son unas 500 líneas (JSON-RPC, HTTP con streaming y respuestas JSON), y debe pasar por el propio flujo de Tenshi. El SDK traería muchos paquetes transitivos (y, cuando se decidió, Express 5: ahora Tenshi mismo corre sobre Express 5). Si las versiones de Express o de Node no coinciden, hay que volver a ejecutar las pruebas de MCP.
- **Tokens con alcance en lugar de OAuth 2.1** en la primera versión: los tokens se pueden revocar, vencen, tienen un alcance y se comprueban en cada llamada. Mueren con «cerrar todas las sesiones». OAuth queda como mejora futura.
- **Servidor sin estado** (sin `Mcp-Session-Id`; GET y DELETE responden 405), válido según la especificación y amigable con los clústeres.
- **Servidores MCP externos** (el lado cliente): sus definiciones quedan **congeladas al sincronizar** y las revisa un administrador, para defenderse del «rug pull» y del envenenamiento de las descripciones de las herramientas. Una lista de permitidos («allow-list») de la plataforma y una protección SSRF cuidan la conexión.
- `mcp.use_tools` es solo para administradores por defecto; `mcp.connect` va al rol client (sus herramientas son solo lo que su rol ya permite por REST).
- Solo se exponen los prompts declarados (`mcpPrompts`): publicar todos los prompts de sistema sería una fuga de prompts (LLM07). Las auditorías registran los **nombres** de los argumentos, nunca los valores.

## Alternativas consideradas

- **Herramientas MCP escritas a mano con su propia lógica.** Duplica y se desalinea.
- **El SDK oficial.** Es cómodo, pero pesado, y esconde el flujo que necesitamos controlar.
- **OAuth 2.1 primero.** Necesita metadatos del recurso, un servidor de autorización, registro dinámico y PKCE; los clientes de hoy configuran un token en un encabezado.

## Consecuencias

- Las rutas que transmiten en streaming (SSE) no pueden ser herramientas (la herramienta de chat de IA fija `stream: false`); las rutas que leen sus propios encabezados (`Idempotency-Key`, multipart) no se pueden declarar tal como están.
- La petición dentro del proceso imita los objetos request/response de Node; una actualización mayor de Node o de Express exige ejecutar las pruebas de `McpServerParts`.
- Un JSON inválido lo responde el «body parser» (un 400 de Tenshi), no el `-32700` de JSON-RPC.

## Guías y pruebas relacionadas

- [MCP: servidor y cliente](../modules/mcp.md), [Guardrails](../modules/guardrails.md), [OpenAPI, Postman y el cliente](../modules/openapi-and-generator.md)
- `test/unit/McpServerParts.test.ts`, `test/unit/McpClientParts.test.ts`, `test/integration/Mcp.test.ts`, `test/e2e/Mcp.e2e.test.ts`, `test/e2e/McpMulti.e2e.test.ts`
