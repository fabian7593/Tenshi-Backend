# MCP: servidor y cliente

> **Módulos cubiertos:** `mcp`
> **Nivel:** avanzado  ·  **Tiempo de lectura:** 20 min
> English: [original](../../en/modules/mcp.md)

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

**MCP** (Model Context Protocol) es un lenguaje común que permite a un asistente de IA usar las "herramientas" (tools) de otros programas: buscar en una base de datos, crear una página, leer un calendario. En vez de que cada asistente invente su propio enchufe, MCP define uno solo. Una herramienta tiene un nombre, una descripción y los datos que acepta.

Tenshi habla MCP en **dos direcciones**. Conviene no mezclarlas:

| | Tenshi como **SERVIDOR** | Tenshi como **CLIENTE** |
|---|---|---|
| ¿Quién es la IA? | Un asistente **externo** (un asistente de escritorio, un editor) que pertenece a uno de tus usuarios. | **Tus propios** agentes (las ejecuciones de agente de [IA y agentes](ai-and-agents.md)). |
| ¿Qué usa? | Las herramientas de **tu app**. | Las herramientas de **otros sistemas**. |
| ¿Qué son las herramientas? | Rutas que tus módulos **declaran** (`mcpTools`). Al llamarlas, la ruta se ejecuta dentro de tu proceso, igual que si el usuario la hubiera llamado por REST. | Las herramientas de servidores MCP externos que un admin puso en una **lista de permitidos** (allow-list). |
| ¿Cómo prueba quién es? | Un **token MCP** (`tmcp_...`) que crea el usuario. | Credenciales que el admin guardó, **cifradas**. |
| ¿Dónde está el control? | Permisos del usuario + el alcance del token. | La lista de permitidos + la aprobación humana por herramienta. |

El módulo está **apagado por defecto** (`MODULES.mcp`). Mientras está apagado sus rutas responden 404 y Tenshi no llama a ningún servidor externo.

## 2. Un ejemplo pequeño y completo

Todas las respuestas de abajo son reales (proveedor de IA falso, un servidor MCP externo falso en la máquina local). Aquí el servidor externo se llama `docs`.

### Parte A. Tenshi como SERVIDOR: un asistente externo usa tu app

**A1. El usuario crea un token MCP.** Se muestra **una sola vez**. Pedimos un token limitado a una herramienta.

```bash
curl -X POST http://localhost:3000/mcp/tokens \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "name": "My assistant", "tools": ["ai_chat"], "expires_in_days": 30 }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 100,
    "name": "My assistant",
    "token_prefix": "tmcp_xxxxxxx",
    "tools": ["ai_chat"],
    "organization_id": null,
    "status": "active",
    "expires_at": "2026-12-30T00:18:13.627Z",
    "last_used_at": null,
    "revoked_date": null,
    "created_date": "2026-11-30T00:18:13.000Z",
    "token": "<mcp-token>"
  },
  "info": "The MCP token was created: copy it now, it is not shown again"
}
```

| Campo | Significado |
|---|---|
| `token` | El secreto (`tmcp_` + 43 caracteres al azar). **Solo esta respuesta lo tiene.** Tenshi guarda únicamente su SHA-256. |
| `token_prefix` | Los primeros 12 caracteres, para que reconozcas el token en la lista. |
| `tools` | El alcance: solo estas herramientas. `null` significa todas las herramientas que el rol del usuario puede usar. |
| `expires_at` | Como máximo `MCP.SERVER.TOKEN_DAYS` (90) días. |

`GET /mcp/tokens` lista tus tokens con los mismos campos, pero nunca el `token`.

**A2. El asistente saluda** (`initialize`) con `Authorization: Bearer <mcp-token>`. En este endpoint no hay JWT ni API key.

```bash
curl -X POST http://localhost:3000/mcp \
  -H "Authorization: Bearer {{mcp_token}}" -H "Content-Type: application/json" \
  -d '{ "jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "my-client", "version": "1.0" } } }'
```

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "protocolVersion": "2025-06-18",
    "capabilities": { "tools": { "listChanged": false }, "prompts": { "listChanged": false } },
    "serverInfo": { "name": "Tenshi", "version": "1.0.0" },
    "instructions": "The tools of this server run the routes of the application with the permissions of your account."
  }
}
```

**A3. Pregunta qué herramientas puede usar** (`tools/list`). Un token con `tools: ["ai_chat"]` ve solo esa. Un token sin alcance, de un usuario normal, ve estas seis: `ai_chat`, `ai_get_conversation`, `rag_ask`, `rag_documents`, `rag_search`, `report_query`. Esta es la entrada de `ai_chat`, con dos de sus argumentos; el esquema de entrada se construye desde tu `openapi.json`:

```json
{
  "name": "ai_chat",
  "description": "Chat with the assistant of the application. Send conversation_id to go on with an earlier conversation; the answer has it.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "message": { "type": "string", "minLength": 1, "description": "What the user says" },
      "conversation_id": { "type": "string", "description": "A conversation of the user to go on with" }
    },
    "additionalProperties": false
  },
  "annotations": { "readOnlyHint": false, "destructiveHint": true, "openWorldHint": false }
}
```

**A4. Llama a la herramienta** (`tools/call`):

```bash
curl -X POST http://localhost:3000/mcp -H "Authorization: Bearer {{mcp_token}}" -H "Content-Type: application/json" \
  -d '{ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": { "name": "ai_chat", "arguments": { "message": "Hello over MCP" } } }'
```

```json
{
  "jsonrpc": "2.0",
  "id": 4,
  "result": {
    "content": [
      { "type": "text",
        "text": "{\"conversation_id\":\"55c6ee7a-44fa-483a-a2f7-aa262ca25f22\",\"answer\":\"You said: Hello over MCP\",\"finish_reason\":\"stop\",\"usage\":{\"input_tokens\":22,\"output_tokens\":6,\"total_tokens\":28},\"model\":\"fake-chat\",\"provider\":\"fake\",\"latency_ms\":0}" }
    ]
  }
}
```

El `text` es el `data` que habría respondido `POST /ai/chat`. La ruta se ejecutó de verdad: mismo permiso, mismo tenant, mismos créditos de IA, misma auditoría.

**A5. Qué pasa cuando no debería funcionar.**

Una herramienta fuera del alcance del token (`ai_get_conversation`):

```json
{ "jsonrpc": "2.0", "id": 5,
  "error": { "code": -32003, "message": "The MCP token cannot use the tool ai_get_conversation (it is not in its tools)" } }
```

Sin token: HTTP 401 con el encabezado `WWW-Authenticate: Bearer realm="mcp"` y

```json
{ "jsonrpc": "2.0", "id": 1,
  "error": { "code": -32001, "message": "Send an MCP token: Authorization: Bearer tmcp_... (POST /mcp/tokens creates one)" } }
```

**A6. Revocar.** `DELETE /mcp/tokens/100` responde el token con `"status": "revoked"` y `"info": "The MCP token was revoked: it stops working at once"`. La siguiente llamada con ese token: HTTP 401, `"message": "The MCP token is not valid"`. El mismo 401 le pasa a **todos** los tokens del usuario después de `POST /auth/logout_all` ("cerrar todas las sesiones").

### Parte B. Tenshi como CLIENTE: tus agentes usan una herramienta de otro sistema

La historia: un admin deja que los agentes usen la herramienta `search` (gratis) y la herramienta `create_page` (que cambia algo afuera, así que una persona debe aprobar cada llamada) de un servidor externo de documentos.

**B1. El admin agrega el servidor a la lista de permitidos.** Las credenciales se envían una vez y nunca vuelven.

```bash
curl -X POST http://localhost:3000/mcp/servers \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "name": "docs", "url": "https://docs.example.com/mcp", "description": "The documents of the company",
        "auth_type": "header", "auth_header": "X-Api-Key", "credentials": "{{docs_api_key}}",
        "tools": [ { "name": "search", "approval": false }, { "name": "create_page", "approval": true } ] }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 31,
    "name": "docs",
    "url": "https://docs.example.com/mcp",
    "description": "The documents of the company",
    "auth_type": "header",
    "auth_header": "X-Api-Key",
    "has_credentials": true,
    "tools": [
      { "name": "search", "approval": false, "synced": false, "description": null },
      { "name": "create_page", "approval": true, "synced": false, "description": null }
    ],
    "synced_date": null,
    "timeout_ms": 15000,
    "is_active": true,
    "created_date": "2026-11-30T00:18:16.000Z",
    "updated_date": null
  },
  "info": "The MCP server was added to the allowlist: sync it (POST /mcp/servers/:id/sync) to offer its tools"
}
```

| Campo | Significado |
|---|---|
| `name` | Letras minúsculas, dígitos, `_`, máximo 20. **Nunca cambia.** El modelo ve las herramientas como `docs__search`, `docs__create_page`. |
| `has_credentials` | `true`. El secreto en sí **nunca** se devuelve. |
| `tools[].approval` | `true` (por defecto desde 3.2.6) = una persona aprueba antes cada llamada de esa herramienta. `false` la deja ejecutarse sola, salvo cuando llevaría afuera datos de la aplicación después de que el modelo leyó un texto de afuera ([por qué](guardrails.md#un-ataque-en-un-idioma-que-nadie-previó)). |
| `tools[].synced` | Si la última sincronización revisó esta herramienta. A los agentes solo se les ofrecen herramientas sincronizadas. |

**B2. El admin sincroniza.** Tenshi se conecta al servidor, lee `tools/list` y guarda las definiciones **revisadas** de las herramientas permitidas.

```bash
curl -X POST http://localhost:3000/mcp/servers/31/sync -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "data": {
    "server": {
      "id": 31, "name": "docs", "has_credentials": true, "synced_date": "2026-11-30T00:18:16.591Z", "is_active": true,
      "tools": [
        { "name": "search", "approval": false, "synced": true, "description": "Searches the documents" },
        { "name": "create_page", "approval": true, "synced": true, "description": "Creates a page in the documents" }
      ]
    },
    "remote_tools": [
      { "name": "search", "description": "Searches the documents", "allowed": true, "refused": null },
      { "name": "create_page", "description": "Creates a page in the documents", "allowed": true, "refused": null }
    ],
    "missing": []
  },
  "info": "The tools of the MCP server were read and checked"
}
```

`remote_tools` lista todo lo que ofrece el servidor remoto; `allowed` dice si el admin lo permitió y `refused` da el motivo cuando se rechazó una descripción (mira "tool poisoning" más abajo). `missing` nombra las herramientas permitidas que el servidor ya no tiene.

**B3. Una ejecución de agente usa la herramienta y se pausa para pedir aprobación.** La ejecución de agente `writer` carga las herramientas con `externalMcpTools(["docs"])`. El modelo pide llamar a `docs__create_page`. Como esa herramienta tiene `approval: true`, la ejecución **se pausa antes de llamarla**. `POST /ai/runs` la inicia, y luego `GET /ai/runs/{id}` muestra:

```json
{
  "data": {
    "id": "b374bbd0-4693-4f4b-bbde-caf9cd70ad41",
    "name": "docs-writer",
    "status": "paused",
    "pause": {
      "reason": "approval",
      "message": "We stopped before \"docs__create_page\", an action that changes something outside. Do you approve it?",
      "detail": { "step": 0, "agent": "writer", "tool": "docs__create_page", "arguments": { "title": "Refunds" } },
      "actions": [
        { "action": "continue", "body": { "approve": true } },
        { "action": "continue", "body": { "approve": false } },
        { "action": "close", "body": null }
      ]
    },
    "steps_count": 1,
    "steps": [
      { "index": 0, "agent": "writer", "kind": "agent", "status": "awaiting_approval",
        "summary": "waiting for approval of the tool docs__create_page", "provider": "fake", "model": "fake-chat", "tool_calls": [] }
    ]
  }
}
```

`pause.detail` es lo que tu pantalla le muestra a la persona: **qué herramienta** (`docs__create_page`) y **con qué datos** (`{ "title": "Refunds" }`). En este momento el servidor externo ha recibido **cero** llamadas de herramienta (la prueba las contó).

**B4. La persona aprueba** (o rechaza con `{ "approve": false }`):

```bash
curl -X POST http://localhost:3000/ai/runs/b374bbd0-4693-4f4b-bbde-caf9cd70ad41/continue \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "approve": true }'
```

La respuesta es la ejecución con `"status": "queued"` y `"info": "The run goes on from its last step"`.

**B5. La ejecución termina.** Ahora `GET /ai/runs/{id}` dice `"status": "completed"`, `"output": "The page is ready."`, y el paso tiene `"tool_calls": [ { "name": "docs__create_page", "status": "ok", "duration_ms": 93 } ]`. Lo que vio el servidor externo es, en orden:

```json
{ "calls_before_approval": 0,
  "calls_after": 1,
  "last_call": { "name": "create_page", "arguments": { "title": "Refunds" },
                 "has_api_key_header": true,
                 "idempotency_key": "b374bbd0-4693-4f4b-bbde-caf9cd70ad41:0:c1" } }
```

Las credenciales viajaron en el encabezado `X-Api-Key` y la llamada lleva una **idempotency key** (llave de idempotencia), así que si el worker muere y la llamada se repite, el servidor remoto puede reconocerla. Si la persona hubiera enviado `{ "approve": false }`, la herramienta no se llamaría para nada y al modelo se le diría que fue rechazada.

También es real esto: los endpoints en orden son `POST /mcp/servers` → `POST /mcp/servers/{id}/sync` → `POST /ai/runs` → `GET /ai/runs/{id}` (pausada) → `POST /ai/runs/{id}/continue` → `GET /ai/runs/{id}` (completada). Para cambiar más tarde si una herramienta necesita aprobación: `PUT /mcp/servers/31` con la lista completa `{ "tools": [ { "name": "search", "approval": false }, { "name": "create_page", "approval": false } ] }`.

**B6. Un servidor que no está en la lista.** Errores reales al llamar al código con nombres no permitidos (no se abre ninguna conexión):

```
not_allowed:      The MCP server "not_in_the_list" is not in the allowlist of Tenshi (or it is not active)
tool_not_allowed: The tool "delete_everything" is not one of the allowed tools of the MCP server "docs"
```

Los dos se auditan como eventos de seguridad (`mcp.external_call_refused`).

## 3. Cómo funciona por dentro

### (a) Qué hace cada lado

```mermaid
flowchart LR
    subgraph OUT[Asistente externo de un usuario]
      A[Cliente MCP]
    end
    subgraph T[Tu app de Tenshi]
      E[POST /mcp] --> C[Catálogo: solo herramientas declaradas]
      C --> R[La ruta, en el mismo proceso, como el usuario]
      AG[Ejecución de un agente] --> X[externalMcpTools]
      X --> D[McpServerDirectory: lista de permitidos]
    end
    subgraph EXT[Servidor MCP externo]
      S[docs]
    end
    A -- "Bearer tmcp_..." --> E
    D -- "credenciales en un encabezado, https" --> S
```

**Lado servidor.** Cada módulo declara lo que ofrece en `defineModule`:

```ts
mcpTools: [ { name: "ai_chat", operation: "POST /ai/chat", permission: "ai.create", fixed: { stream: false },
              description: "Chat with the assistant of the application." } ]
```

- `operation` es una ruta de tu app; `permission` es el mismo permiso que esa ruta revisa; `fixed` son valores que siempre se envían y que el modelo no ve; `readOnly` marca las herramientas de solo lectura.
- 3.1.22: los agentes de la app reciben estas mismas herramientas como la persona que empieza la ejecución ([IA y agentes](ai-and-agents.md)): una herramienta `readOnly` corre sola, cualquier otra espera la aprobación de la persona. `forAgents: false` deja una herramienta solo para los clientes MCP (las herramientas de `/ai` nunca se ofrecen a los agentes), y `hidden: ["token", "accept_url"]` saca claves de la respuesta de todo modelo y de los pasos de una ejecución (`organization_invite`: el enlace va solo por correo). Los módulos de Tenshi agregan `organization_members`, `organization_roles`, `organization_invite` (modo multi-tenant) y `rag_documents`.
- 3.1.23: escribe la herramienta para el modelo, no para la ruta. `arguments: { q: "Part of a name. Leave it out for everybody" }` ofrece solo esos argumentos opcionales, con esas palabras (las páginas, los órdenes y las fechas quedan fuera: un modelo pequeño llena todo filtro que ve; un argumento obligatorio siempre se ofrece). `fields: ["first_name", "email", "role_code"]` deja solo esos datos de cada fila: menos tokens, y sin identificadores en la respuesta. Los agentes además reciben una nota cuando un filtro dejó la lista vacía, o cuando las filas son una página de una lista más larga.
- 3.1.24: `texts: async (args, person) => ({ role_code: "Colaborador" })` dice cómo lee los valores que son códigos la persona que aprueba una llamada, en su idioma. Van en el detalle de la pausa junto a los argumentos exactos, nunca en su lugar, y pueden nombrar uno que el modelo no escribió (su valor por defecto).
- 3.1.25: `prepare: async person => ({ description, inputSchema })` escribe la herramienta para cada persona, o la deja fuera con `null` (`report_query` nombra los datos que esa persona puede preguntar, y nada más). 3.1.27: aquí `person` también trae su `role` e `isAdmin`, y `organization_invite` nombra los roles que esa persona puede dar, así que un modelo no puede inventar uno. `card: async (args, person) => ({ kind: "report", data: { query } })` dice qué dibuja el chat debajo de la respuesta. El mensaje la guarda, así que `data` debe decir qué preguntar de nuevo, nunca la respuesta.
- No se expone nada más: no existe un "todas las rutas" automático. Dos módulos activos no pueden declarar el mismo nombre de herramienta (la app no arranca). Una herramienta cuya ruta no está en `openapi.json` no se ofrece (ejecuta `npm run contract`).
- En `tools/call`, Tenshi construye una petición a su propia ruta **dentro del proceso** (sin red), con la identidad del token. Un campo del cuerpo que también es un parámetro de la consulta va en el cuerpo. Pasa por las mismas capas que REST: rol/permiso, tenant, validación del DTO, créditos de IA, límites de peticiones («rate limit»), auditoría. La respuesta es el `data` de la ruta como texto; un 4xx/5xx se convierte en `isError` con el estado y el mensaje.
- `GET /mcp/tools` le muestra al usuario lo que verá su cliente MCP. `prompts/list` y `prompts/get` sirven solo los prompts del registro que un módulo declara en `mcpPrompts` (no todos los prompts: eso filtraría prompts de sistema).
- El endpoint no guarda estado: no hay sesiones, así que `GET /mcp` y `DELETE /mcp` responden 405 y un clúster no necesita compartir nada. Protocolo: JSON-RPC 2.0, revisiones `2025-06-18` (preferida), `2025-03-26` y `2024-11-05`. Errores: `-32601` método desconocido, `-32602` argumentos malos, `-32003` no permitido, `-32001` token malo.

**Lado cliente.** `externalMcpTools(["docs"])` devuelve herramientas para el ciclo de herramientas del agente. Cada una se llama `docs__<tool>`; `sideEffects` es la bandera `approval`; todas necesitan el permiso `mcp.use_tools` para el usuario de la ejecución (guardrail `tool_policy`, mira [Guardrails](guardrails.md)); lo que responde una herramienta llega al modelo **encerrado como datos no confiables**.

### (b) La lista de permitidos de servidores externos

- **Quién la administra:** un admin, con el permiso `mcp.manage` (se da solo al rol admin). Es una tabla de la plataforma (`mcp_servers`), no por organización. Rutas: `GET/POST /mcp/servers`, `GET/PUT/DELETE /mcp/servers/:id`, `POST /mcp/servers/:id/sync`. Cada cambio es una transacción y un evento de auditoría de **seguridad** (`mcp_server.created|updated|deleted|synced`), nunca con el secreto.
- **Un servidor que no está en ella:** Tenshi **nunca se conecta**. `McpServerDirectory` es el único lugar que construye un cliente MCP. Un nombre que falta, inactivo o borrado se rechaza **antes de cualquier conexión de red** (`not_allowed`), y una herramienta que el admin no permitió también se rechaza (`tool_not_allowed`).
- **La URL se revisa** como la URL de un «webhook»: solo `http`/`https` (**`https` es obligatorio en producción**), sin usuario ni contraseña dentro, y (protección contra SSRF) no debe resolver a una dirección privada, de loopback o de enlace local. Esto se revisa al agregar el servidor y otra vez antes de cada llamada y al conectar (sin DNS rebinding). `MCP.CLIENT.BLOCK_PRIVATE_NETWORKS` es `"auto"` (bloquea solo en producción); `MCP.CLIENT.ALLOWED_HOSTS` lista los hosts en los que confías. Las redirecciones **no se siguen** (un 3xx es un error, así que las credenciales nunca viajan a otro host). Una llamada tiene un tiempo límite (`MCP.CLIENT.TIMEOUT_MS`, 15 s) y un límite de tamaño (`MAX_RESPONSE_BYTES`, 1 MB).
- **Lo que ve el modelo es lo que el admin revisó.** En la sincronización Tenshi guarda solo las definiciones de las herramientas permitidas, después de revisarlas: un nombre válido, una descripción sin instrucciones para el modelo (un intento de **tool poisoning** se rechaza) y un esquema de entrada limpiado a datos simples (sin `pattern`, que podría colgar el validador con una expresión regular mala; profundidad y tamaño limitados). Si el servidor cambia una descripción más tarde, nada cambia hasta la próxima sincronización. Una URL nueva olvida las definiciones guardadas.

### (c) Credenciales

1. El admin envía el secreto una vez en `credentials`. Tenshi lo cifra con **AES-256-GCM** usando la llave `MCP.ENCRYPTION_KEY` y guarda `credentials_encrypted` en la base de datos (formato `v1.<iv>.<tag>.<data>`; la prueba confirmó que no contiene el secreto). El cifrado está atado al nombre del servidor: copiar el valor a otra fila no lo descifra.
2. La llave es un **valor de configuración que se lee de la variable de entorno `TENSHI_MCP_ENCRYPTION_KEY`**, nunca escrito en un archivo que subes al repositorio. En producción debe tener al menos 32 caracteres al azar (la guarda de arranque lo revisa).
3. La API **nunca devuelve** el secreto: solo `has_credentials: true`. Los eventos de auditoría nunca lo contienen.
4. El secreto se **descifra solo en memoria, en el momento de la llamada**, y se envía en un encabezado de la petición: `Authorization: Bearer <secret>` (`auth_type: "bearer"`) o el encabezado que nombres (`auth_type: "header"`, por ejemplo `X-Api-Key`). Como es un encabezado, **https es obligatorio en producción** (si no, cualquiera en el camino podría leerlo).
5. **Si la llave se pierde o cambia:** los secretos guardados no se pueden descifrar. Error real: `SecretBoxError: The stored secret cannot be decrypted (another key, a changed value or another owner)`. Las llamadas a servidores con credenciales fallan hasta que el admin envíe las credenciales otra vez (`PUT /mcp/servers/:id` con `credentials`), lo que las cifra con la llave actual. No hay forma de recuperar el secreto viejo: ese es el punto. **Rotar la llave** significa entonces: poner la llave nueva y volver a ingresar las credenciales de cada servidor. Si la llave está vacía, no se puede crear un servidor con credenciales y las rutas responden 503 (`not_configured`): `A server with credentials needs MCP.ENCRYPTION_KEY (TENSHI_MCP_ENCRYPTION_KEY) to keep them encrypted`. Guarda una copia de la llave en tu gestor de secretos.

### (d) Aprobación humana, configurable

- El admin marca `approval: true|false` **por herramienta**, en la lista de permitidos (`POST /mcp/servers`, o más tarde `PUT /mcp/servers/:id` con `tools`).
- Una herramienta con `approval: true` es una herramienta "con efectos secundarios" para el ciclo del agente. Cuando el modelo la pide, la ejecución **se pausa** (`reason: "approval"`) **antes** de la llamada, y la ejecución guarda la herramienta y los argumentos exactos (`pause.detail`).
- Los endpoints, en orden: `GET /ai/runs/{id}` (o el SSE `GET /ai/runs/{id}/events`, que termina con un evento `pause`) muestra la pausa → la persona envía `POST /ai/runs/{id}/continue` con `{ "approve": true }` o `{ "approve": false }` (o `POST /ai/runs/{id}/close` para detenerla) → solo el dueño de la ejecución puede hacerlo.
- Después de detectar una inyección en el resultado de cualquier herramienta, **toda** herramienta con efectos secundarios espera a una persona aunque tu código tenga un hook de aprobación automática.
- Cada llamada se audita (`mcp.external_tool_called`: servidor, herramienta, ok, duración, ejecución; nunca los datos).

### (e) Tokens del servidor MCP

- **Crear:** `POST /mcp/tokens { name, tools?, expires_in_days? | expires_at? }` con un JWT normal y el permiso `mcp.connect` (los roles admin y client lo tienen). El token es `tmcp_` + 256 bits al azar; solo se guardan su SHA-256 y sus primeros 12 caracteres; se muestra una sola vez.
- **Alcances:** `tools` es una lista de nombres de herramientas (mira `GET /mcp/tools`). Un alcance reduce; nunca da más de lo que da el rol. Sin alcance: todas las herramientas que el rol puede usar.
- **Vencimiento:** `expires_in_days` o una fecha de fin `expires_at`, como máximo `MCP.SERVER.TOKEN_DAYS` (90, que también es el valor por defecto). Un usuario puede tener como máximo `MCP.SERVER.MAX_TOKENS_PER_USER` (10) tokens funcionando a la vez (409 si no).
- **Se revisa en cada petición:** que exista, no esté revocado ni vencido; que el usuario esté activo y **no haya cerrado todas las sesiones después de crear el token** (`POST /auth/logout_all` o un reinicio de contraseña mata todos los tokens MCP de ese usuario); que en modo multi-tenant el usuario siga siendo miembro activo de la organización del token; y que el rol tenga `mcp.connect`. Una revisión fallida es HTTP 401 `The MCP token is not valid` (sin pista de por qué) y un evento de auditoría `mcp.auth_failed`. Dos rechazos dicen por qué, con 403, porque la persona puede hacer algo: el rol perdió `mcp.connect`, o la empresa del token apagó "Conecta tu IA" (mira (f)).
- **Revocar:** `DELETE /mcp/tokens/:id`, con efecto inmediato.
- **Conectar un cliente por HTTP.** En la configuración de tu cliente MCP (el archivo exacto depende del cliente) pon la URL y el encabezado:

```json
{ "mcpServers": { "my-app": {
    "url": "https://your-app.example.com/mcp",
    "headers": { "Authorization": "Bearer {{mcp_token}}" } } } }
```

- **Conectar un cliente por stdio** (para desarrollo; muchos clientes de escritorio solo inician programas locales). `npm run mcp:stdio` es un puente pequeño que envía cada línea a `POST /mcp` de un Tenshi en ejecución. El token **nunca es un argumento**: viene de la variable de entorno `TENSHI_MCP_TOKEN` que el cliente define en su propia configuración. `TENSHI_MCP_URL` es opcional (por defecto `http://localhost:<SERVER.PORT>/mcp`). Los mensajes para humanos van a stderr, solo las respuestas van a stdout.

```json
{ "mcpServers": { "my-app": {
    "command": "npm",
    "args": ["run", "mcp:stdio", "--silent"],
    "cwd": "./path/to/your/tenshi/app",
    "env": { "TENSHI_MCP_TOKEN": "{{mcp_token}}", "TENSHI_MCP_URL": "http://localhost:3000/mcp" } } } }
```

(`--silent` evita que npm imprima su propio banner dentro del flujo.)

### (f) Conecta tu IA y Herramientas de IA (las pantallas de la fase 4)

Dos pantallas de la web usan estas rutas. Quién usa cada una:

| Pantalla | Quién | Qué hace | Ejemplo en un SaaS conocido |
|---|---|---|---|
| **Conecta tu IA** (cuenta) | Cualquier persona con `mcp.connect` (miembro, admin, dueño) | Crea un token con un nombre y una fecha de fin, lo copia una vez, lo pega en Claude Desktop o Cursor, ve dónde se usó por última vez y lo revoca. | Los "personal access tokens" de GitHub o Notion. |
| **Conecta tu IA** (empresa) | El dueño o un admin de la empresa (`mcp.organization`) | Enciende o apaga, para toda la empresa, que su gente conecte su propia IA. | El interruptor de Slack que deja a un espacio de trabajo bloquear apps de terceros. |
| **Herramientas de IA** (plataforma) | El super admin (`mcp.manage`) | Agrega un servidor MCP externo, lo sincroniza, elige qué herramientas suyas pueden llamar los agentes de la app y lo quita. | La página de "conectores" del admin de un espacio de trabajo. |

- **`GET /mcp/connect`** responde en una llamada lo que la pantalla necesita: `server_url` (la dirección que usan los clientes, de `MCP.SERVER.PUBLIC_URL`; `null` cuando está vacío, y entonces la web muestra la dirección de la API que conoce), `token_days`, `max_tokens`, `tokens_in_use` (tokens que funcionan de la persona en todas sus empresas, el número que cuenta el límite) y `organization` (`null` sin empresa; si no, `{ "tokens_allowed": true|false }`).
- **La fecha de fin.** `POST /mcp/tokens` también acepta `expires_at` (fecha y hora, por ejemplo `2027-01-31T23:59:59Z`) en lugar de `expires_in_days`: después de ahora y como máximo `MCP.SERVER.TOKEN_DAYS` días adelante. Mandar los dos es un 400.
- **La empresa de la sesión.** En modo multi-tenant `GET /mcp/tokens` lista solo los tokens creados en la empresa de la sesión (sin empresa, los creados sin una), y `DELETE /mcp/tokens/:id` de un token de otra empresa es un 404. Un token siempre se crea en la empresa de la sesión y solo funciona ahí. En modo single-tenant no cambia nada.
- **Dónde se usó por última vez.** Cuando un cliente saluda (`initialize`), su nombre (`clientInfo.name`, por ejemplo `claude-ai` o `cursor-vscode`) se guarda como `last_client` junto a `last_used_at`, como texto plano de 100 caracteres como máximo.
- **El interruptor de una empresa.** `GET /mcp/organization` y `PUT /mcp/organization { "tokens_allowed": false }` (permiso `mcp.organization`, alcance organización, roles dueño y admin). Una empresa que nunca decidió lo permite (sin fila en `mcp_organization_settings`). Apagado: no se crean tokens nuevos ahí (403, razón `organization_off`), y todos los tokens creados ahí se detienen **al instante** con 403 y una frase que el cliente puede mostrar: `Your company does not let its people connect their own AI now (its owner or an admin can turn it on)`. Los tokens no se revocan: al encenderlo de nuevo vuelven a funcionar. Cada cambio es un evento de auditoría de seguridad `mcp.organization_changed` (`changes: { connect_allowed }`).
- **Las herramientas que ofrece un servidor.** Un servidor se puede agregar sin `tools`. `POST /mcp/servers/:id/sync` guarda la lista de todas las herramientas que ofreció el servidor (`offered: [{ name, description, refused, allowed }]` en las respuestas): `refused` dice por qué una nunca se puede permitir (por ejemplo, su descripción trae instrucciones para el modelo), `allowed` si está en la lista de permitidos. El super admin elige con `PUT /mcp/servers/:id { "tools": [...] }` (una lista vacía está bien) y sincroniza de nuevo: solo las herramientas permitidas y sincronizadas llegan a los agentes. Una URL nueva olvida la lista.

### Rutas y permisos

| Ruta | Permiso | Quién |
|---|---|---|
| `POST /mcp` | Token MCP + rol con `mcp.connect` | Un cliente MCP |
| `GET /mcp/tools`, `GET /mcp/connect`, `GET/POST /mcp/tokens`, `DELETE /mcp/tokens/:id` | `mcp.connect` | Admin, client |
| `GET/PUT /mcp/organization` | `mcp.organization` (alcance organización) | Dueño, admin de la empresa |
| `GET/POST /mcp/servers`, `GET/PUT/DELETE /mcp/servers/:id`, `POST /mcp/servers/:id/sync` | `mcp.manage` | Admin |
| Usar herramientas externas en una ejecución de agente | `mcp.use_tools` | Admin por defecto |

Se auditan como eventos de seguridad: `mcp.tool_called` (nombres de los argumentos, nunca sus valores), `mcp.tool_denied`, `mcp.auth_failed`, `mcp.token_created`, `mcp.token_revoked`, `mcp_server.created|updated|deleted|synced`, `mcp.external_tool_called`, `mcp.external_call_refused`, `mcp.organization_changed`.

Configuración (mira [CONFIGURATION.md](../CONFIGURATION.md)): `MODULES.mcp` (false), `MCP.ENCRYPTION_KEY` (env `TENSHI_MCP_ENCRYPTION_KEY`), `MCP.SERVER.{PUBLIC_URL "", RATE_LIMIT 60/min, TOKEN_DAYS 90, MAX_TOKENS_PER_USER 10, TIMEOUT_MS 120000, MAX_RESULT_CHARS 100000}`, `MCP.CLIENT.{TIMEOUT_MS 15000, MAX_RESPONSE_BYTES 1000000, MAX_RESULT_CHARS 8000, BLOCK_PRIVATE_NETWORKS "auto", ALLOWED_HOSTS []}`.

## 4. Por qué se hizo así

- **Las herramientas MCP son rutas declaradas, ejecutadas en el proceso** ([ADR 0014](../adr/0014-mcp-tools-are-declared-routes.md)). La alternativa era escribir dos veces la lógica de cada herramienta, o exponer todas las rutas automáticamente. Una herramienta que es una ruta pasa exactamente por el mismo permiso, tenant, créditos, validación y auditoría que REST, y exponer solo lo que declara un módulo evita filtrar rutas de admin. El costo: una herramienta debe tener su ruta en `openapi.json`, y las rutas que transmiten por streaming o leen archivos multipart no pueden ser herramientas.
- **Las ejecuciones reanudables** ([ADR 0011](../adr/0011-resumable-agent-runs.md)) hacen barata la pausa de aprobación: la ejecución se guarda en el paso anterior a la herramienta y sigue después de la decisión, incluso días más tarde.
- **Dependencias opcionales** ([ADR 0020](../adr/0020-optional-dependencies.md)): Tenshi implementa la parte pequeña de MCP que necesita (unas 500 líneas) en vez de agregar el SDK oficial, que trae otra versión de Express y muchos paquetes que de todos modos tendrían que pasar por el propio flujo de tokens, tenant y auditoría de Tenshi.
- **Tokens con alcance en vez de OAuth 2.1.** Hoy los clientes MCP configuran un encabezado. Un token que se puede revocar, que vence, que tiene alcance y que se revisa de nuevo en cada petición da la seguridad necesaria; OAuth es una posible mejora futura.
- **Un token muere con `logout_all`.** Una cuenta comprometida se limpia con un solo gesto.
- **Servidor sin estado.** La especificación lo permite y funciona en un clúster sin compartir nada.
- **Definiciones de herramientas congeladas.** Defensa contra el "rug pull" (un servidor cambia una descripción después de que el admin confió en él) y contra descripciones envenenadas.
- **Costo aceptado:** un módulo más que operar, una lista de permitidos de toda la plataforma (no por organización) y una llave de cifrado que debes cuidar.

## 5. Qué protege

- **Una base de datos robada** no da tokens MCP que funcionen (solo hashes) ni credenciales externas (están cifradas y atadas al nombre del servidor).
- **Un token robado** queda limitado por el alcance, el vencimiento y la revocación, y muere con `logout_all`. Nunca da más que el rol del usuario. Un token de la organización A no puede leer datos de B (la ruta se ejecuta en el tenant del token; salir de la organización apaga el token), y el dueño de una empresa puede detener al instante todos los tokens de su gente.
- **SSRF y fugas de credenciales:** solo URLs de la lista de permitidos, direcciones privadas bloqueadas en producción, sin redirecciones, https en producción.
- **Inyección de prompts («prompt injection») a través de una herramienta:** los resultados se encierran como datos, las descripciones se revisan, las herramientas con efectos secundarios necesitan a una persona.
- **Exceso de autonomía:** aprobación por herramienta, permiso `mcp.use_tools`, y la pausa guarda los argumentos exactos que la persona está aprobando.
- **Dinero:** las llamadas MCP a rutas de IA cobran los créditos de IA del usuario (402 si no tiene).
- **Auditoría:** cada llamada y cada rechazo queda registrado, con los nombres de los argumentos pero nunca los valores.
- Errores comunes evitados: el token como argumento de un comando (historial del shell), secretos devueltos por una API, confiar en un servidor porque respondió una vez.

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---|---|
| `test/e2e/Mcp.e2e.test.ts` | `a user creates MCP tokens: shown once, listed without the token...`; `lists only the declared tools the role may use`; `refuses a request without a valid token (401, audited)...`; `a call runs its route as the user: audited, and the credits of the AI are charged (402 without them)`; `the admin keeps the allowlist of external servers: ... the credentials are never answered`. |
| `test/e2e/McpMulti.e2e.test.ts` | `the same user does not see the data of an organization with the token of another one`; `leaving an organization stops the token of that organization at once`. |
| `test/e2e/McpConnect.e2e.test.ts` | `REQUIRED: a token of company A never reads nor changes anything of company B, and never does more than its person may`; `a company turns off the tokens of its people...`; `AI tools: the super admin adds a server without tools, syncs it, chooses among the tools it offers...`. |
| `test/unit/McpConnect.test.ts` | La fecha de fin, el interruptor de una empresa (403 con palabras), los tokens de la empresa de la sesión, `last_client`, `offered`, `MCP.SERVER.PUBLIC_URL`. |
| `test/integration/Mcp.test.ts` | `a server out of the allowlist, an inactive one and a tool it does not allow are refused before any connection`; `gives the agents one tool per allowed and synced tool; the approval of a person pauses the run`; `a tool answer with injected instructions changes nothing...`; `the tools run only for a user who has mcp.use_tools in the run`. |
| `test/unit/McpServerParts.test.ts` | `describe: the MCP tokens` (`are checked on every request: unknown, revoked, expired...`); `the identity of a user without a JWT` (sessions closed); `every tool the modules of the application declare has its route in openapi.json`; `describe: the stdio bridge for development`. |
| `test/unit/McpClientParts.test.ts` | `refuses a bad name, a schema too big and a description with instructions for the model ("tool poisoning")`; `keeps the credentials encrypted for one server, and they only decrypt for it`; `checks the URL of a server like the URL of a webhook (SSRF)`; `never follows a redirect...`. |
| `test/support/FakeMcpServer.ts` | El servidor externo falso en 127.0.0.1 que usan las pruebas: sin red real. |

## 7. Para entrevistas

**P:** ¿Qué es MCP y qué hace Tenshi con él?
**R:** MCP es un protocolo para que los asistentes usen herramientas. Tenshi es un **servidor** (un asistente externo usa las herramientas que declaran tus módulos, como rutas ejecutadas dentro del proceso) y un **cliente** (sus propios agentes usan herramientas de servidores externos de una lista de permitidos del admin).

**P:** ¿Cómo evitas que una herramienta MCP se salte tu seguridad?
**R:** Una herramienta es una ruta declarada que se ejecuta dentro del proceso con la identidad del token, así que se aplican la misma revisión de permisos, filtro de tenant, validación, créditos y auditoría. El alcance del token solo puede reducir, y el permiso se revisa otra vez antes de la llamada.

**P:** ¿Cómo guardas las credenciales de los servidores externos?
**R:** Con AES-256-GCM y una llave que viene de una variable de entorno, atada al nombre del servidor, nunca devuelta por la API, descifrada solo en memoria al momento de la llamada y enviada en un encabezado sobre https. Si la llave se pierde, los secretos no se pueden recuperar y hay que ingresarlos de nuevo.

**P:** ¿Cómo funciona la aprobación con una persona en el ciclo (human-in-the-loop)?
**R:** El admin marca `approval` por herramienta. La herramienta pasa a ser una herramienta con efectos secundarios para el ciclo del agente, así que la ejecución se pausa antes de llamarla, con la herramienta y los argumentos guardados. Una persona llama a `continue` con `approve` en true o false; la ejecución sigue desde su punto de control («checkpoint»). Después de detectar una inyección, incluso los hooks de aprobación automática se ignoran.

**P:** ¿Por qué no usar OAuth para los tokens MCP?
**R:** Hoy los clientes solo envían un encabezado, y los tokens con alcance, que vencen, que se pueden revocar, guardados como hash y revalidados en cada petición cubren la necesidad. Además mueren con `logout_all`. OAuth 2.1 agregaría metadatos, registro dinámico de clientes y PKCE: un paso posible más adelante.

## 8. Pruébalo tú

Ejecuta las pruebas del protocolo, de los tokens y del puente stdio (sin base de datos, sin red):

```bash
npx jest test/unit/McpServerParts.test.ts test/unit/McpClientParts.test.ts
```

Observa: pruebas como `are checked on every request: unknown, revoked, expired...` pasan. Luego lee la prueba `keeps the credentials encrypted for one server, and they only decrypt for it` y cambia el nombre de servidor que se usa para descifrar: el descifrado falla, y eso es lo que protege un valor copiado.

Para probarlo con un cliente real: pon `MODULES.mcp` en `true`, ejecuta `npm run migration:run`, inicia la app, crea un token con `POST /mcp/tokens` y ponlo en el `env` de la configuración stdio de la sección 3(e).

---
**Anterior:** [Guardrails (OWASP LLM Top 10)](guardrails.md) · **Siguiente:** [Prompts y evals](prompts-and-evals.md) · **Índice:** [Índice de la documentación](../README.md)
