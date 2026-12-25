# IA y agentes

> **Módulos cubiertos:** `ai`
> **Nivel:** intermedio  ·  **Tiempo de lectura:** 14 min
> English: [original](../../en/modules/ai-and-agents.md)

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

El módulo `ai` le da a tu app una forma segura de hablar con modelos de lenguaje: chat con memoria, respuestas JSON estructuradas, «embeddings» y **ejecuciones de agente** («agent runs»). Nunca llamas a un proveedor directamente. Llamas a `AIClient`, y él elige el proveedor, cuenta los tokens, cobra los créditos de IA y aplica los «guardrails» (barreras de seguridad).

Una **ejecución de agente** es un programa pequeño que llama al modelo varias veces (escribir un borrador, revisarlo, corregirlo, usar una herramienta). Cada ejecución es un trabajo («job») de la cola durable, con un **punto de control** («checkpoint») después de cada paso. Si el «worker» muere, la ejecución sigue desde el último paso. Si la persona está a punto de gastar demasiados créditos, o una herramienta necesita aprobación, la ejecución **se pausa** y espera a una persona.

## 2. Un ejemplo pequeño y completo

Todas las respuestas de abajo vienen del proveedor `fake` (sin red, sin claves, sin costo). Con un proveedor real la forma es la misma.

**Paso 1: chat.** `POST /ai/chat` responde y te da un `conversation_id` para continuar más tarde.

```bash
curl -X POST http://localhost:3000/ai/chat \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "message": "What can you do?" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "conversation_id": "da6c55a8-53af-4f9a-a370-c4a1c715d385",
    "answer": "You asked: \"What can you do?\"",
    "finish_reason": "stop",
    "usage": { "input_tokens": 23, "output_tokens": 8, "total_tokens": 31 },
    "model": "fake-chat",
    "provider": "fake",
    "latency_ms": 0
  },
  "info": "AI request completed"
}
```

| Campo | Significado |
|---|---|
| `conversation_id` | Envíalo de vuelta en la siguiente llamada para conservar la memoria (solo su dueño puede). |
| `finish_reason` | Por qué se detuvo el modelo (`stop`, longitud, llamada a herramienta...). |
| `usage` | Tokens de esta llamada. Los mismos números van a la tabla `ai_usage`. |
| `provider`, `model` | Quién respondió de verdad (útil cuando un respaldo tomó el control). |

**Paso 2: inicia una ejecución de agente.** La ejecución de ejemplo `draft-verify-refine` resume un texto. Escribe un borrador, lo revisa con código (límite de palabras, palabras clave) y lo refina hasta que pasan las revisiones.

```bash
curl -X POST http://localhost:3000/ai/runs \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "agent": "draft-verify-refine",
        "input": { "text": "Our refund policy: refunds take 30 days.", "max_words": 10, "keywords": ["refund"] } }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": "f0322b8e-8a7c-4454-88fb-93649c94b432",
    "name": "draft-verify-refine",
    "status": "queued",
    "user_id": "754f006e-ff68-4028-9bfd-82dd1f40a16c",
    "conversation_id": "3522646b-9ad0-4668-8b03-70b4efc0b61d",
    "pause": null,
    "is_partial": false,
    "close_reason": null,
    "cancel_requested": false,
    "output": null,
    "output_preview": null,
    "error": null,
    "knowledge": null,
    "steps_count": 0,
    "usage": { "input_tokens": 0, "output_tokens": 0, "total_tokens": 0 },
    "credits": 0,
    "duration_ms": 0,
    "created_date": "2026-11-30T00:05:33.000Z",
    "updated_date": "2026-11-30T00:05:33.000Z",
    "finished_date": null,
    "steps": []
  },
  "info": "The run is queued: follow it with GET /ai/runs/{id}/events (or GET /ai/runs/{id})"
}
```

La ruta no espera al modelo. Solo crea la ejecución y su job, y responde `queued`.

**Paso 3: sigue el progreso** con Server-Sent Events (`GET /ai/runs/{id}/events`). Cada paso llega una sola vez. Este es el flujo real, acortado (se omiten los pasos 3 a 5 y 7 a 11):

```
id: 0
event: step
data: {"index":0,"agent":"drafter","kind":"agent","round":1,"status":"ok","summary":"This first draft is much too long for the very small limit of words that the task gave us here today.","duration_ms":302,"input_tokens":80,"output_tokens":40,"credits":120,"provider":"fake","model":"fake-chat","prompt":{"key":"ai.sample.drafter","version":1},"tool_calls":[]}

id: 2
event: step
data: {"index":2,"agent":"max-words-10","kind":"verifier","round":1,"status":"rejected","summary":"it has 21 words; the maximum is 10","duration_ms":0,"input_tokens":0,"output_tokens":0,"credits":0,"provider":null,"model":null,"prompt":null,"tool_calls":[]}

id: 5
event: step
data: {"index":5,"agent":"must-include","kind":"verifier","round":1,"status":"rejected","summary":"it must mention: refund","duration_ms":0,"input_tokens":0,"output_tokens":0,"credits":0,"provider":null,"model":null,"prompt":null,"tool_calls":[]}

id: 6
event: step
data: {"index":6,"agent":"refiner","kind":"agent","round":2,"status":"ok","summary":"Refunds take 30 days.","duration_ms":278,"input_tokens":90,"output_tokens":10,"credits":100,"provider":"fake","model":"fake-chat","prompt":{"key":"ai.sample.refiner","version":1},"tool_calls":[]}

id: 11
event: step
data: {"index":11,"agent":"must-include","kind":"verifier","round":2,"status":"ok","summary":"passed","duration_ms":0,"input_tokens":0,"output_tokens":0,"credits":0,"provider":null,"model":null,"prompt":null,"tool_calls":[]}

event: done
data: {"id":"f0322b8e-8a7c-4454-88fb-93649c94b432","name":"draft-verify-refine","status":"completed","output":"Refunds take 30 days.","steps_count":12,"usage":{"input_tokens":170,"output_tokens":50,"total_tokens":220},"credits":220,"duration_ms":582,"finished_date":"2026-11-30T00:05:34.000Z", "...": "..."}
```

| Campo de un `step` | Significado |
|---|---|
| `index` | Posición del paso; también es el `id` de SSE. Reconéctate con `?after=<index>` para saltarte lo que ya viste. |
| `kind` | `agent` (una llamada al modelo) o `verifier` (código, gratis). |
| `status` | `ok`, o `rejected` cuando un verificador encontró un problema. |
| `round` | Ronda del ciclo escribir/revisar (3 rondas como máximo, `AI.AGENTS.MAX_ROUNDS`). |
| `credits` | Créditos de IA cobrados por este paso (0 si es código). |
| `prompt` | Qué prompt del registro y qué **versión** usó este paso (mira [Prompts y evaluaciones](prompts-and-evals.md)). |

El último evento es `done` (o `pause`, o `error`) y después el flujo se cierra.

**Cuando una ejecución falla (3.1.27).** La ejecución responde `"status": "failed"` y `error: { code, message }` (`null` en cualquier otro estado). `message` es para la persona: qué pasó y qué hacer, en su idioma, sin rutas, códigos ni nombres del programa. `code` es para tu pantalla.

| `error.code` | La persona lee | Cuándo |
|---|---|---|
| `ai_unavailable` | La IA no respondió. Inténtalo de nuevo en un momento. | El proveedor está caído, lento u ocupado, o su respuesta no se pudo leer. |
| `model_not_available` | El modelo de IA de esta tarea no está disponible ahora. | Su clave o sus ajustes están mal, los márgenes lo pausaron, o el plan no lo tiene. |
| `too_long` | Era demasiado largo para el modelo de IA. Prueba con un texto más corto. | El texto pasa los límites. |
| `guardrail` | Se detuvo por seguridad. | Un guardrail lo rechazó ([Guardrails](guardrails.md)). |
| `interrupted` | Se interrumpió antes de terminar. Inténtalo de nuevo. | El job que trabajaba en ella murió y nadie la tomó otra vez. |
| `changed` | La aplicación cambió mientras se hacía. Iníciala de nuevo. | Un despliegue quitó el agente o cambió sus pasos. |
| `unexpected` | Algo salió mal y no se pudo terminar. Inténtalo de nuevo. | Cualquier otra cosa. |

Lo que dijo de verdad el error es para ti: queda en la columna `ai_runs.error_message`, en el log del servidor y en el evento `ai_run.failed`, y ninguna ruta de una persona lo responde. Las mismas palabras entran en la conversación de la ejecución. En todas las respuestas de la API la regla es la misma: `info` es para quien programa (puede nombrar una ruta), y una pantalla decide con `data.reason` y escribe su propio texto.

**Paso 4: una pausa por créditos.** Ahora piensa en una persona cuyo plan dice «pausar al 14 % de mis créditos». La ejecución hizo el borrador (400 créditos), y antes de la siguiente llamada al modelo pasaría el límite. `GET /ai/runs/{id}` muestra (acortado):

```json
{
  "data": {
    "id": "2e2858e8-db4c-448f-b34a-269a52f5fb9a",
    "name": "draft-verify-refine",
    "status": "paused",
    "pause": {
      "reason": "budget",
      "message": "We stopped because you reached 14% of your credits. Shall we continue or close here?",
      "detail": { "percent": 14, "used_percent": 16, "available": 9600 },
      "actions": [
        { "action": "continue", "body": null },
        { "action": "close", "body": null }
      ]
    },
    "steps_count": 6,
    "credits": 400,
    "steps": [ { "index": 0, "agent": "drafter", "status": "ok", "credits": 400 }, "..." ]
  }
}
```

| Campo | Significado |
|---|---|
| `pause.reason` | `budget`, `approval`, `user` (una pregunta), `limit` (demasiadas rondas o llamadas a herramientas) o `stalled`. |
| `pause.message` | Texto para el usuario final, tomado de `messages.json`. |
| `pause.detail` | Datos para tu interfaz: aquí el porcentaje configurado, el porcentaje que alcanzaría la siguiente llamada y los créditos que aún quedan. |
| `pause.actions` | Los botones que tu interfaz puede mostrar y el cuerpo que envía cada uno. |

Los seis pasos de la ronda 1 se conservan. La persona decide:

```bash
curl -X POST http://localhost:3000/ai/runs/2e2858e8-db4c-448f-b34a-269a52f5fb9a/continue \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" -d '{}'
```

La respuesta es la ejecución otra vez con `"status": "queued"`, `"pause": null` y `"info": "The run goes on from its last step"`. Cuando el worker termina, la ejecución queda `completed` con `"output": "Refunds take 30 days."` y el refinador es la única llamada al modelo hecha después de la pausa (el borrador no se paga dos veces). `POST /ai/runs/{id}/close` la terminaría ahora mismo con el resultado parcial.

**Paso 5: lee el uso.** `GET /ai/usage?size=2` da una fila por cada llamada al modelo (la respuesta real, acortada a la primera fila):

```json
{
  "data": {
    "scope": "user",
    "totals": { "calls": 3, "errors": 0, "input_tokens": 193, "output_tokens": 58, "total_tokens": 251, "credits": 0 },
    "rows": [
      {
        "id": 2795, "organization_id": null, "purpose": "agent:refiner", "operation": "chat",
        "profile": "fast", "input_tokens": 90, "output_tokens": 10, "total_tokens": 100, "credits": 0,
        "status": "ok", "error_code": null,
        "run_id": "f0322b8e-8a7c-4454-88fb-93649c94b432",
        "prompt_key": "ai.sample.refiner", "prompt_version": 1, "guardrails": null
      }
    ]
  },
  "pagination": { "total": 3, "page": 1, "size": 2, "total_pages": 2 }
}
```

Un usuario normal ve solo sus propias filas (`scope: "user"`), y en modo multiempresa solo las de la empresa activa; el super admin ve todas (`scope: "all"`). El texto del prompt nunca se guarda, solo la clave y la versión.

Cada fila guarda la empresa en la que se hizo la llamada (`organization_id`, `null` en modo de una sola empresa) y los créditos que se le cobraron (`credits`, 0 mientras el módulo `credits` está apagado o la llamada fue gratis). Un cliente ve créditos, tokens y el perfil; el proveedor y el modelo solo cuando `AI.USAGE.CUSTOMERS_SEE` es `"models"`; el costo real en dólares (`cost_usd`) solo la plataforma (el super admin).

**Paso 6: el resumen de un periodo.** `GET /ai/usage/summary` suma las llamadas de un periodo por un grupo. Sin parámetros es mi uso de este mes por día:

```
GET /ai/usage/summary?scope=organization&group_by=user&from=2026-12-01&to=2026-12-13
```

```json
{
  "data": {
    "scope": "organization", "group_by": "user", "from": "2026-12-01", "to": "2026-12-13",
    "totals": { "calls": 41, "errors": 1, "input_tokens": 152000, "output_tokens": 34000, "total_tokens": 186000, "credits": 1240 },
    "rows": [
      { "key": "7c1d2e3f-...", "label": "Example Owner", "calls": 23, "errors": 1, "input_tokens": 94000, "output_tokens": 21000, "total_tokens": 115000, "credits": 720 },
      { "key": "0b6f3c4e-...", "label": "Example Member", "calls": 18, "errors": 0, "input_tokens": 58000, "output_tokens": 13000, "total_tokens": 71000, "credits": 520 }
    ]
  }
}
```

| Parámetro | Valores | Por defecto |
|---|---|---|
| `scope` | `mine` (mis llamadas; en modo multiempresa, en la empresa activa), `organization` (todas las personas de la empresa activa; pide `ai.usage_organization`), `platform` (todas las empresas; solo el super admin) | `mine` |
| `group_by` | `day`, `purpose`, `profile`, `tier` (3.1.4), `user`, `model` (plataforma, o `CUSTOMERS_SEE: "models"`), `organization` (solo plataforma), `prompt` (3.1.10, solo plataforma: `"ai.chat@3"`, la clave y la versión) | `day` |
| `from`, `to` | `YYYY-MM-DD`, ambos incluidos, días del reloj del servidor; como mucho 366 días | el 1 de este mes, hoy |
| `user_id` | una persona (alcances `organization` y `platform`) | todos |

La plataforma recibe además `cost_usd` y `average_ms` (3.2.3: cuánto tarda una respuesta, en milisegundos, sin las llamadas que fallaron). Las filas por `day` van de la más vieja; las demás, de la que gastó más créditos. `label` es el nombre de la persona (`user`) o de la empresa (`organization`), `null` en los otros grupos. Un alcance que quien lee no puede usar responde 403; un valor mal escrito, 400 con el campo. Como mucho 500 filas.

El uso propio de la plataforma (la fila con `key: null` cuando la plataforma agrupa por `organization` o `user`: los exámenes de
los modelos y las tareas del sistema) nunca se cobra, así que su `credits` es 0. Desde 3.2.5 esa fila trae también
`credits_equivalent`: lo que costaría en créditos con las tarifas de hoy (`null` sin el módulo `credits`). Es el «≈ 120» junto a
«La propia app» en la pantalla de uso de la plataforma.

**¿Cuál elijo? (`AI.USAGE.CUSTOMERS_SEE`)**

- `"tiers"` (por defecto): los clientes ven niveles del producto (`fast`, `smart`), no quién vende el modelo. Elígelo cuando vendes «IA estándar» e «IA avanzada» y quieres cambiar de proveedor sin explicarlo. Ejemplo: un CRM con un asistente que usa un modelo local en el plan gratis y uno de pago en Pro.
- `"models"`: los clientes ven también el proveedor y el modelo, y pueden agrupar por modelo. Elígelo cuando el modelo es parte de lo que vendes. Ejemplo: una herramienta para programadores donde el cliente elige entre dos modelos con nombre.

En los dos casos los dólares no salen de la plataforma: un cliente ve créditos.

**Nunca a pérdida (3.1.2).** Con el módulo `credits`, un modelo de pago necesita su precio en `AI.PRICES`, una tarifa de créditos debe guardar `AI.MARGIN.MIN_PERCENT`, un plan no puede dar más IA de la que paga, y un modelo que cae bajo el margen responde `503 model_blocked` (los super admins reciben aviso). `GET /ai/margins` muestra el margen de cada modelo y plan. Ver [créditos de IA](credits.md).

**Niveles de IA: estándar y avanzada (3.1.4).** Lo que compra un cliente es un nivel, no un modelo. `AI.TIERS` le da a cada nivel una lista ordenada de perfiles (N modelos):

```json
"TIERS": { "standard": ["default"], "advanced": ["smart"] }
```

- `POST /ai/chat` recibe `tier` (`standard` por defecto, o `advanced`). La llamada usa el primer perfil del nivel que el plan puede usar y que los márgenes no bloquean: cuando un modelo cae bajo el margen (3.1.2) responde el siguiente, y solo cuando no queda ninguno la llamada responde `503 model_blocked`.
- **El plan decide.** El nivel avanzado es para los planes pagos con la función `ai_advanced` (`features` del plan). Sin ella, `tier: "advanced"` responde `403 model_not_in_plan`, y lo mismo cualquier llamada a un modelo que solo usan los perfiles avanzados (también un agente que nombra ese perfil). Un plan gratis (el de por defecto, sin precio) solo usa los modelos que no cuestan nada, como uno local: sus créditos nunca le cuestan plata a la plataforma.
- `GET /ai/tiers` dice qué niveles puede usar mi plan ahora (`reason`: `not_in_plan`, `paused`, `not_configured`), sin los modelos, para que la pantalla muestre el nivel o el botón de cambiar de plan.
- Cada llamada de un nivel lo dice en `ai_usage.tier`; el resumen de uso agrupa por él (`group_by=tier`), así el cliente ve «estándar» y «avanzada» y nunca el proveedor.
- Los márgenes cuentan para cada plan solo los modelos que alcanza: un plan gratis solo el local, un plan sin IA avanzada nunca el modelo avanzado (regla 4, `AI.MARGIN.PLAN_MAX_PERCENT`). `GET /ai/margins` muestra `advanced_ai` y `free_models_only` de cada plan.
- Cada perfil de `AI.TIERS` tiene que existir y tener un modelo de chat: un error de tipeo detiene el servidor con el nombre.
- Solo con el módulo `billing` encendido; sin él (o sin ningún plan, una plataforma que solo vende paquetes) todos los modelos están abiertos.

**¿Cuál elijo? (un nivel o un modelo: `AI.CHAT.PICKER`, 3.2.2)**

| Valor | Qué ve la persona en el chat | Elígelo cuando | Como |
|---|---|---|---|
| `"tiers"` (por defecto, recomendado) | **IA estándar** o **IA avanzada**. Los modelos quedan ocultos, así que cambias uno sin avisarle a nadie. | Tus clientes compran un resultado, no un modelo: una tienda, una clínica, una agencia. | Notion AI, Intercom |
| `"models"` | Los modelos de `AI.TIERS`, con un nombre y lo que cuesta cada uno al lado del primero: «Rápido ×1», «Piensa a fondo ×4». | Tus clientes conocen los modelos y eligen para cada trabajo: programadores, gente que escribe todo el día. | Cursor, Perplexity, GitHub Copilot |

```json
"PROFILES": { "fast": { "MODEL": "...", "LABEL": "Rápido" }, "deep": { "PROVIDER": "anthropic", "MODEL": "...", "LABEL": "Piensa a fondo" } },
"TIERS": { "standard": ["fast"], "advanced": ["deep"] },
"CHAT": { "PICKER": "models" }
```

Con `models`, `GET /ai/tiers` responde `picker: "models"` y `models`: `{ id, name, tier, multiplier, available, reason, app }`, primero los del nivel estándar. El chat recibe el `id` como `model` (también «Otra respuesta», el contexto y el resumen).

- **Solo los modelos de la lista.** Un `model` que no está en `AI.TIERS` responde 400, y cualquier `model` responde 400 con el selector `tiers`. El plan y los márgenes deciden como siempre: un modelo del nivel avanzado necesita `ai_advanced` (`403 model_not_in_plan`), y uno que está en pausa dice `paused`.
- **El que se elige es el que responde.** Si está en pausa, ningún otro toma su lugar (con un nivel, sí lo hace el siguiente perfil de su lista).
- **`multiplier`** compara lo que gastan los modelos en créditos (`ai_credit_rates`) en una pregunta usual: 3 tokens leídos por cada uno escrito. `1` es igual que el primer modelo de la lista. Ejemplo: el primero gasta 1 crédito en una pregunta y «Piensa a fondo» 4, así que dice ×4. Es `null` sin el módulo `credits`.
- **`app`** dice si el modelo puede trabajar en la app: los que no pasaron el examen de los agentes solo conversan. Con `AI.AGENTS.PROFILE`, ese modelo hace el trabajo en la app, elija lo que elija la persona.
- **Muestra los mismos nombres en el uso:** `AI.USAGE.CUSTOMERS_SEE: "models"` va con este selector; con `"tiers"` el uso sigue mostrando los niveles.

**¿Cuál elijo? (los niveles de un plan)**

| Vendes | `AI.TIERS` | Planes |
|---|---|---|
| Una sola IA para todos | `standard: ["default"]`, `advanced: []` | nada que configurar |
| Un plan gratis con un modelo local y planes pagos con uno mejor | `standard: ["cheap", "default"]` | el plan gratis solo usa `default` (local); los pagos usan `cheap` y caen a `default` |
| Una IA premium para los planes altos | `standard: ["cheap"]`, `advanced: ["smart", "cheap"]` | la función `ai_advanced` en los planes que la incluyen |

**Respuestas en vivo y «Detener» (3.1.6).** `POST /ai/chat` con `stream: true` responde Server-Sent Events: `start` con el `conversation_id` (llega con el primer pedazo), eventos `delta` con pedazos de texto a medida que el modelo escribe, y al final `done` con los mismos datos de la respuesta JSON (o `error`). El botón «Detener» llama a `POST /ai/conversations/{id}/stop` (3.1.27). Responde `{ "id", "stopped": true }`, o `false` cuando no se estaba escribiendo nada:

- el proveedor deja de generar (Tenshi cierra su conexión con el modelo; sin reintento ni error);
- lo que se generó se guarda en la conversación (`ai_messages.kind = "stopped"`) y sigue siendo historia para el próximo mensaje, así que «continúa» funciona;
- solo se cobra eso: la entrada y el texto generado. Gana la cuenta que mandó el proveedor (Anthropic y Gemini mandan la entrada al inicio); OpenAI y Ollama la mandan al final, así que en una respuesta detenida Tenshi cuenta el texto como lo hacen los modelos en promedio (unas 4 letras por token en inglés, un token por carácter en chino o japonés), nunca más que la reserva. Detenida antes de que el modelo recibiera la petición: nada.
- el flujo termina con su `done`, con `finish_reason: "stopped"`; `ai_usage` guarda la llamada como `ok` con los tokens cobrados, y los créditos se liquidan como en cualquier llamada.

```js
const id = crypto.randomUUID();   // el id de una conversación nueva, hecho aquí: «Detener» funciona antes de la primera palabra
const response = await fetch("/ai/chat", { method: "POST", headers,
  body: JSON.stringify({ message, stream: true, new_conversation_id: id }) });
// leer response.body: "event: start" (conversation_id), "event: delta" ... "event: done"
botonDetener.onclick = () => fetch(`/ai/conversations/${id}/stop`, { method: "POST", headers });
```

**Salir del chat no pierde la respuesta (3.1.27).** Un miembro pide un resumen largo, cierra el navegador y abre el chat en su teléfono: ahí está la pregunta, y después su respuesta. Cerrar la conexión **no** es «Detener»:

- **La pregunta se guarda cuando se hace**, no cuando termina su respuesta. Su mensaje tiene `kind: "asking"`, y `GET /ai/conversations` y `GET /ai/conversations/{id}` dicen `answering: true` mientras alguien escribe la respuesta. Una pantalla que abre la conversación vuelve a preguntar cada pocos segundos hasta que sea `false`; para entonces la pregunta es un `message` normal con su respuesta.
- **`new_conversation_id`** es un UUID que tu cliente hace para una conversación nueva (nunca junto con `conversation_id`: `400`). El cliente conoce su dirección antes de la primera palabra, así que una página que se abre otra vez la encuentra.
- **Una respuesta a la vez, y nada se cobra dos veces.** Una pregunta enviada otra vez responde `409`, antes de preguntar o cobrar nada, con `data.reason`:

| `reason` | Qué pasó | Qué hace una pantalla |
|---|---|---|
| `still_answering` (+ `conversation_id`) | Esta conversación todavía escribe la respuesta anterior. | La espera, u ofrece «Detener». |
| `same_question` (+ `conversation_id`) | La persona tiene la misma pregunta respondiéndose en otra conversación nueva (un doble clic, dos pestañas). | Abre esa conversación. |
| `conversation_exists` | El `new_conversation_id` ya está usado. | Hace otro. |

- **Una pregunta sin respuesta.** Cuando no se pudo responder, quien está ahí lee por qué y no queda nada; quien se fue encuentra un mensaje de `kind: "note"` que lo dice. Si el servidor se detiene a la mitad, nadie firma la respuesta durante 30 segundos, `answering` vuelve a ser `false` y la pregunta se puede hacer otra vez.
- Borrar una conversación detiene la respuesta que estaba escribiendo.
- La migración `AiOpenQuestions` agrega `ai_conversations.answering_since` y `answering_stop`.

**¿Cuál elijo? (`AI.CHAT.ON_LEAVE`)**

| Valor | Cuando la persona se va | Elígelo cuando |
|---|---|---|
| `"finish"` (por defecto, recomendado) | La respuesta sigue, se guarda y está ahí cuando vuelve. Se cobra completa. | Casi siempre. Un teléfono que pierde la señal no pierde la respuesta. |
| `"stop"` | La respuesta termina ahí: se guarda lo que ya estaba escrito, y solo eso se cobra. | Cada respuesta es cara y nadie la lee después (un cuadro de ayuda que olvida cada pregunta). |

Aplica a las respuestas con `stream: true`; una respuesta JSON siempre termina.

> **¿Es estándar?** Sí. ChatGPT y Claude siguen escribiendo la respuesta cuando sales del chat, y está ahí cuando vuelves.

**¿Cuál elijo? (JSON o en vivo)**

| Quieres | Manda | Por qué |
|---|---|---|
| Una pantalla de chat donde la persona lee mientras el modelo escribe, con un botón «Detener» | `stream: true` | las primeras palabras llegan en un segundo; detener ahorra dinero (ChatGPT, Claude.ai) |
| Una respuesta para tu propio código (un resumen que guardar, una clasificación) | `stream: false` (lo de siempre) | una sola respuesta JSON, más simple de manejar |
| Un agente que trabaja por minutos | una corrida (`POST /ai/runs`) | tiene sus propios eventos, pausas y presupuesto (paso 3 de arriba) |

**Conversaciones (3.1.7).** Cada persona ve y ordena sus propios chats:

| Ruta | Qué hace |
|---|---|
| `GET /ai/conversations?page=&size=&q=` | Mis conversaciones, la última usada primero, sin los mensajes. `q` busca en el título. En modo multiempresa, las de la organización activa. |
| `GET /ai/conversations/{id}` | Una conversación con sus mensajes (`kind`: `message`, `stopped`, `asking` y `note` (3.1.27, arriba) o los de una corrida de agentes). |
| `PATCH /ai/conversations/{id}` `{ "title": "..." }` | Un título nuevo (de 1 a 200 caracteres). Mantiene su lugar en la lista. |
| `DELETE /ai/conversations/{id}` | La borra para siempre, con sus mensajes. `409` mientras una corrida de agentes siga trabajando en ella (cierra o cancela la corrida primero); las corridas que terminaron guardan su propio registro. |

- Solo su dueño la renombra o la borra (la conversación de otra persona responde `404`, también al super admin, que solo puede leerla).
- Permisos: `ai.get_all` (la lista), `ai.update` (renombrar) y el nuevo `ai.delete` (borrar), dados a los roles admin y cliente.
- Privacidad: la exportación (`GET /privacy/export`) trae cada conversación con sus mensajes y su `kind`; borrar la cuenta las borra todas. Una conversación borrada no se exporta: ya no existe.

**¿Cuál elijo? (guardar o borrar un chat)**

| Quieres | Haz | Por qué |
|---|---|---|
| Encontrar un chat viejo | `GET /ai/conversations?q=reembolso` | el título es el inicio del primer mensaje, o el que la persona le puso |
| Ordenar sin perder nada | `PATCH` con un título claro | sigue en la lista y en la exportación |
| Quitar algo privado | `DELETE` | se va para siempre, como borrar un chat en ChatGPT; no se puede recuperar |

**Otra respuesta, y el costo de cada respuesta (3.1.15).** Una pantalla de chat muestra debajo de cada respuesta lo que costó, y un botón para preguntar de nuevo:

| Ruta o campo | Qué hace |
|---|---|
| `credits` en la respuesta de `POST /ai/chat` (y en su evento `done`) | Los créditos de IA que se cobraron por esta respuesta (0 sin el módulo `credits`, o cuando el modelo no cuesta nada). |
| `credits` de cada mensaje de `GET /ai/conversations/{id}` | Lo mismo, guardado con la respuesta (0 para una pregunta). Una respuesta detenida dice su costo aquí: su stream no manda `done`. |
| `usage` de cada mensaje de `GET /ai/conversations/{id}` (3.1.16) | Por qué costó eso: `input_tokens` es lo que leyó el modelo (la pregunta, el historial que va con ella y las instrucciones), `output_tokens` lo que escribió. Los créditos son esos tokens por la tarifa del modelo, redondeados hacia arriba ([Créditos de IA](credits.md)). 0 para una pregunta. |
| `POST /ai/conversations/{id}/regenerate` `{ "stream"?, "tier"?, "sources"? }` | «Otra respuesta»: la última pregunta se hace de nuevo, con el historial de antes. Responde como `POST /ai/chat` (JSON, o en vivo con `stream: true`; «Detener» funciona igual). |

- La respuesta nueva toma el lugar de la última. La vieja se guarda como `kind: "replaced"`: no se muestra, no se manda al modelo, no se busca y no se copia; solo la trae la exportación de la cuenta.
- Solo su dueño (la conversación de otra persona responde `404`). `400` cuando la conversación no termina con una respuesta del chat (todavía sin respuesta, o una corrida de agentes). Se cobra como cualquier pregunta; permiso `ai.create`, como el chat.
- La migración `AiMessageCredits` agrega `ai_messages.credits` (0 para las respuestas guardadas antes).

**¿Cuál elijo? (preguntar de nuevo)**

| Quieres | Haz | Por qué |
|---|---|---|
| Una respuesta mejor a la misma pregunta | `POST /ai/conversations/{id}/regenerate` | la respuesta vieja sale de la pantalla y del historial: el modelo empieza de nuevo desde la pregunta |
| Conservar la primera respuesta y seguir sobre ella | `POST /ai/chat` con una pregunta nueva («más corta, por favor») | las dos respuestas quedan, y el modelo lee la primera |

**Las instrucciones del chat (3.1.17).** Lo que el chat sigue además de su propio prompt, para que responda como trabaja una empresa y como le gusta a una persona («Somos una panadería en San José, precios en colones»; «responde corto»). Vacías por defecto, como las instrucciones personalizadas de ChatGPT o las instrucciones de proyecto de Claude.

| Ruta | Qué hace |
|---|---|
| `GET /ai/instructions` | `space`: las de la empresa, la agencia o el espacio del cliente (`null` en modo individual), con `can_edit`, quién las escribió por última vez y `shared_with_clients` (`null` fuera de una agencia). `agency`: lo que la agencia comparte con este espacio de cliente, de solo lectura (si no, `null`). `mine`: las mías, las mismas en cada empresa. Cada una dice su `max_chars` y más o menos cuántos `tokens` suma; `tokens_per_message` los suma todos. |
| `PUT /ai/instructions` `{ "scope": "space" \| "person", "text", "shared_with_clients"? }` | Las escribe; un texto vacío las quita. `space` necesita el permiso `ai.instructions` (admin y dueño por defecto; `403`) y empresas (`409` en modo individual), y queda en la auditoría (`ai_instructions.updated`, con el largo, no el texto). `shared_with_clients`: solo una agencia (si no, `400`); si falta, queda como estaba. Responde la vista del `GET`. |

- Cada pregunta del chat las manda después del prompt `ai.chat`, cada una en su propio bloque, de la más general a la más específica: las de la agencia (si las comparte), las del espacio, las de la persona. El prompt pide seguirlas salvo que pidan romper sus reglas, y un texto no puede cerrar su bloque (sus etiquetas pierden los signos `<` y `>`): lo que escribe una empresa o una persona nunca reemplaza las reglas de la aplicación.
- Son tokens de entrada, que se pagan otra vez en cada mensaje: por eso cada una tiene tope (`AI.INSTRUCTIONS.SPACE_MAX_CHARS`, 4000; `PERSON_MAX_CHARS`, 1500) y la vista dice cuánto suman. Los archivos no van aquí: son fuentes, que se buscan para cada pregunta en vez de mandarse enteras.
- La pieza `instructions` de `AI.FEATURES` (encendida por defecto; vive en el chat). Puede ser una pieza del plan (`AI.PLAN_FEATURES`, el rasgo `ai_instructions`): sin ella las rutas responden `403` y el chat no manda ninguna.
- Privacidad: la exportación trae las mías; borrar la cuenta las borra, y las de una empresa que yo escribí quedan sin decir quién las escribió. Tabla `ai_instructions` (migración `AiInstructions`).

**¿Cuál elijo? (dónde va cada cosa)**

| Quieres que la IA sepa | Ponlo en | Por qué |
|---|---|---|
| Quién es la empresa, su tono, qué no decir nunca | las instrucciones del espacio | corto, y toda pregunta lo necesita |
| Cómo le gustan las respuestas a una persona | las instrucciones de esa persona | las sigue en cada empresa |
| Una lista de precios, una política, un manual | las fuentes (`/rag/documents`) | largo; el chat busca los párrafos que una pregunta necesita |
| Un archivo para una conversación | un adjunto | se va con esa conversación |

**Memoria entre conversaciones (fase 4).** El chat puede recordar datos cortos de una persona de una conversación a otra («dirijo el equipo de ventas», «prefiero los informes en tabla»), como la memoria de ChatGPT o de Claude. Tenshi los guarda en su propia tabla, `ai_memories`, y los agrega a las instrucciones de cada pregunta. Por eso la memoria **no depende del modelo**: Groq (con el proveedor compatible con OpenAI), Ollama, Anthropic o Gemini leen el mismo texto, y cambiar de modelo conserva todo lo que la IA recuerda.

| Ruta | Qué hace |
|---|---|
| `GET /ai/memory?conversation_id=` | Mis recuerdos en esta empresa (los más nuevos primero: `text`, `source` `asked` / `automatic` / `edited`, la conversación y el mensaje de donde salieron, `use_count`, `credits`), si la memoria funciona para mí (`active`), mi interruptor (`person`), el de la empresa (`company`, `null` sin empresas, con `can_edit`), el chat de `conversation_id` (`private` o no) y los `limits`. |
| `POST /ai/memory` `{ "text", "conversation_id"?, "message_id"? }` | «Recordar esto» en un mensaje, o un recuerdo escrito a mano (`source: asked`). El mismo dato dos veces se guarda una. `400` con `reason` `too_long`, `sensitive` o `rules`; `409` con `reason` `memory_off` o `full`. |
| `PUT /ai/memory/:id` `{ "text" }` / `DELETE /ai/memory/:id` | Cambiar uno (`source: edited`, las mismas revisiones) / olvidar uno (también el «Deshacer» del chat). El id de otra persona responde `404`. |
| `DELETE /ai/memory` | Olvidar todo lo mío en esta empresa (`{ "deleted": n }`); mis otras empresas conservan lo suyo. |
| `PUT /ai/memory/switch` `{ "enabled" }` | Enciendo o apago mi memoria. Apagada por defecto: nadie tiene memoria hasta que la enciende. |
| `PUT /ai/memory/chats/:id` `{ "private" }` | «No usar la memoria en este chat»: un chat privado ni usa ni guarda recuerdos. `:id` es una de mis conversaciones o el `new_conversation_id` de una que voy a empezar. |
| `GET /ai/memory/answers/:messageId` | Qué guardó la memoria de una de mis respuestas, y si el modo automático todavía la revisa (`pending`). |
| `GET /ai/memory/company`, `PUT /ai/memory/company` `{ "enabled" }` | La empresa enciende o apaga la memoria para toda su gente (encendida por defecto). Pide `ai.knowledge`, `409` sin empresas, auditado (`ai_memory.company_updated`). |

Todas las rutas piden el permiso `ai.memory` (admin y client, y por eso el dueño, por defecto), salvo el interruptor de la empresa. Mientras el modo es `off` (o el chat está apagado) responden `404` y las pantallas no muestran nada.

```bash
# Enciendo mi memoria y le pido al chat que recuerde algo
curl -X PUT http://localhost:3000/ai/memory/switch -H "Authorization: Bearer $TOKEN" -H "x-api-key: $KEY" \
  -H "Content-Type: application/json" -d '{ "enabled": true }'
curl -X POST http://localhost:3000/ai/chat -H "Authorization: Bearer $TOKEN" -H "x-api-key: $KEY" \
  -H "Content-Type: application/json" -d '{ "message": "Recuerda que prefiero los informes semanales en tabla. ¿Qué mando el lunes?" }'
# → { "answer": "…", "message_id": 310,
#     "memory": { "active": true, "used": 1, "saved": [{ "id": 12, "text": "prefiero los informes semanales en tabla" }],
#                 "refused": null, "pending": false } }
```

El chat muestra «Recordado: prefiero los informes semanales en tabla» debajo de esa respuesta, con «Deshacer» (`DELETE /ai/memory/12`). `refused` dice por qué no se guardó nada: `off` (mi memoria está apagada: `asked` trae lo que pedí, para encenderla y guardarlo con un botón), `company_off`, `private` (este chat no usa la memoria), `not_allowed` (mi rol no tiene `ai.memory`), `sensitive`, `rules`, `instructions` (una orden de olvidar las instrucciones), `too_long` o `full`. `memory` es `null` cuando el modo es `off`.

**Un mensaje que solo pide recordar lo contesta el código.** «Recuerda que compro pan los lunes» recibe una confirmación corta en el idioma del mensaje («Listo, lo recordaré: compro pan los lunes.»), o por qué no se guardó, sin el modelo, sin las fuentes y sin créditos: `finish_reason` `memory`, `credits` 0 y una tarjeta `memory` en `cards` (`{ id, text, known, refused, only }`), que se queda con la conversación. Cuando el mensaje además pregunta algo («Recuerda que compro pan los lunes. ¿Cuánto cuesta el pan integral?»), el dato se guarda y solo la pregunta va a las fuentes y al modelo. Una confirmación no tiene «Otra respuesta» (`400`).

**¿Cuál elijo? (`AI.MEMORY.MODE`)**

| Modo | Qué guarda | Costo | Sirve para |
|---|---|---|---|
| `off` | Nada. Las rutas responden `404` y ninguna pantalla lo muestra. | ninguno | Un SaaS donde nada de una persona puede quedar (salud, legal), o uno sin chat. |
| `explicit` (por defecto) | Solo lo que la persona pide: «recuerda que…» (lo lee el código en los cinco idiomas, sin llamar al modelo) o «Recordar esto» en un mensaje. | ninguno | Casi todo SaaS: la persona siempre sabe qué recuerda la IA. |
| `automatic` | También lo que la IA propone después de una respuesta: una llamada pequeña en un trabajo de la cola (`ai.memory.extract`) que lee la última pregunta y respuesta y propone a lo sumo tres datos. El chat muestra «Recordado: …» con «Deshacer». | una llamada pequeña por respuesta, cobrada en créditos (propósito `chat:memory`) | Un asistente personal de uso diario, como la memoria de ChatGPT. |

- **Nunca se comparte.** Un recuerdo es de una persona en una empresa: ninguna otra persona, ninguna otra empresa y ningún rol con más permisos lo lee. Una persona que trabaja en dos empresas tiene dos memorias separadas. Cada consulta filtra por la persona y la empresa; las pruebas lo demuestran.
- **Nunca guarda:** secretos y llaves, contraseñas, números de tarjeta, números de identidad (pasaporte, seguro social, cédula), correos, teléfonos, salud (enfermedades, tratamientos, embarazo), ni las palabras bloqueadas, competidores y temas prohibidos de las reglas de la empresa (3.1.21). Una pregunta que las reglas detienen no guarda nada. En modo automático al modelo se le dicen los temas prohibidos y el código vuelve a revisar lo que propone.
- **Nunca por encima de las reglas.** Los recuerdos van después de las instrucciones (3.1.17) y antes de las reglas de la empresa (3.1.21), en un bloque que dice que no cambian nada de las reglas, las instrucciones ni las fuentes; un dato no puede cerrar su bloque.
- **Límites.** `AI.MEMORY.MAX_ITEMS` (50) por persona y empresa, `MAX_CHARS_PER_ITEM` (300) cada uno, y `MAX_CHARS_IN_PROMPT` (2000) con cada pregunta: los más usados primero o, con el módulo `embeddings` encendido, los más relacionados con la pregunta. Como las instrucciones, son tokens de entrada que se pagan otra vez en cada mensaje; `GET /ai/context` los cuenta.
- **Tres interruptores.** La empresa (su pestaña de IA, `ai.knowledge`), cada persona (su cuenta, apagada por defecto) y cada chat («No usar la memoria en este chat»).
- Privacidad: la exportación trae todos los recuerdos de la persona en cada empresa y sus interruptores; borrar la cuenta los borra, y el interruptor de una empresa queda sin quién lo cambió. Tablas `ai_memories` y `ai_memory_switches` (migración `AiMemories`).

**¿Cuál elijo? (memoria o instrucciones)**

| Quieres que la IA sepa | Ponlo en | Por qué |
|---|---|---|
| Cómo quiere siempre una persona las respuestas («responde corto») | las instrucciones de esa persona (3.1.17) | se escribe una vez y es igual en todas las empresas |
| Un dato de la persona que sale trabajando («dirijo el equipo de ventas») | la memoria | se guarda desde el propio chat, es de esa empresa, y la persona lo ve y lo borra |
| Lo que toda la gente de la empresa necesita | las instrucciones de la empresa | las escribe quien tiene `ai.instructions` |

**El contexto de una conversación (3.1.18).** Un modelo lee una cantidad limitada de tokens a la vez (su ventana de
contexto). El chat envía todos los mensajes desde el último resumen, así nunca olvida el inicio de una conversación sin
avisar: cuando se acerca a la ventana, los mensajes viejos se vuelven un resumen que el modelo lee en lugar de ellos.

| Ruta | Qué hace |
|---|---|
| `GET /ai/conversations/:id/context?tier=` | `window` (la ventana del modelo del nivel), `reserved` (lo que se guarda para la respuesta: su `MAX_TOKENS`), `room` (el resto), `used` y `percent`, y `parts`: el prompt, las instrucciones, el resumen y los mensajes, en tokens (estimados). `summarizable`: los mensajes que tomaría un resumen ahora; `summary_credits_estimate`: más o menos lo que costaría; `summary_at` y `auto_summary`: cuándo pasa solo; `summary`: el que hay. |
| `GET /ai/context?tier=` (3.1.27) | Lo mismo para un chat que no ha empezado (`conversation_id: null`, sin mensajes): solo lo que va con cada pregunta, el prompt, las reglas y las instrucciones. Así una pantalla muestra cuánto queda desde el primer momento, junto al saldo de `GET /me/credits`. |
| `POST /ai/conversations/:id/summarize` `{ "tier"? }` | «Resumir y seguir» a mano: los mensajes antes de los últimos `KEEP_MESSAGES` (y el resumen anterior) se vuelven un resumen. Se cobra como una respuesta; `409` cuando todavía no hay nada que resumir. |

- Solo: una pregunta que llenaría más del `AI.CHAT.CONTEXT.SUMMARY_AT` (80) por ciento del espacio resume primero, y la
  respuesta lo dice (`summary`: `until_message_id` y `credits`). Una pregunta que no cabe ni sola responde `409`, antes
  de cobrar nada. Con `AUTO_SUMMARY: false` nada se resume solo y una pregunta que no cabe responde `409`.
- La persona sigue viendo todos los mensajes; `GET /ai/conversations/:id` trae el `summary` (su texto, el último mensaje
  que cubre, lo que costaron los resúmenes). Una copia lo conserva. El resumen va cercado como datos: una instrucción
  escrita en la conversación no se vuelve una orden.
- Pon en `AI.CONTEXT_TOKENS` (o en el `CONTEXT_TOKENS` de un perfil) la ventana del modelo. Ollama la recibe como
  `num_ctx`: sin ella, Ollama usa su propia ventana y corta la parte más vieja de una petición larga sin avisar a nadie.
- `AI.LIMITS.MAX_INPUT_CHARS` limita lo que una persona escribe en un mensaje. La petición completa del chat (el prompt,
  las instrucciones, el resumen y el historial) queda limitada por la ventana, que el chat mide: la primera pregunta de
  una conversación nueva que no cabe también responde `409`, antes de cobrar nada.

> **¿Es estándar?** Sí. Claude Code muestra el contexto que queda y compacta una conversación solo cerca del límite (o
> con `/compact`); Cursor muestra qué tan lleno está el contexto; ChatGPT y Claude resumen o sueltan los turnos viejos
> en chats largos. Mostrarlo y decir lo que costó es la versión honesta de lo mismo.

**Lo que la IA puede usar (3.1.19).** Una respuesta puede usar tres tipos de conocimiento, y se combinan:

| Tipo | Qué es | Cuerpo de `POST /ai/chat` |
|---|---|---|
| Fuentes | Los archivos de la empresa (y los adjuntos de la conversación), citados `[1]`, `[2]` | `"sources": true` |
| Conocimiento general | Lo que sabe el modelo | `"general": true` |
| Web | Los resultados de una búsqueda en la web, citados con su enlace | `"web": true` |
| La app (3.1.23) | Lo que la persona puede leer y cambiar en la app, con sus permisos (abajo) | `"app": true` |

Deciden tres niveles, como lo hace Microsoft con Copilot (una política del administrador, y el interruptor de la persona
solo mientras el administrador lo permite):

1. **La plataforma** decide qué tipos existen: las fuentes necesitan el módulo `rag`; la web necesita un proveedor de
   búsqueda (`AI.WEB.PROVIDER`) y, cuando `AI.PLAN_FEATURES` incluye `web`, un plan que la traiga.
2. **La empresa** decide cada tipo: `off` (apagado), `on` (encendido) o `choice` (cada persona elige, empezando con un
   valor por defecto). `GET /ai/knowledge` lo muestra (3.2.5: con `files`, cuántos archivos puede leer la IA ahí, contando los que comparte
   una agencia, para que el chat diga «Todavía no hay archivos» antes de una pregunta); `PUT /ai/knowledge` lo cambia (permiso `ai.knowledge`, admin y
   dueño por defecto; queda en la auditoría como `ai_knowledge.updated`). Una empresa que nunca eligió sigue
   `AI.KNOWLEDGE.DEFAULTS`; en modo single esos valores son la política.
3. **La persona** manda `sources`, `general` y `web` para los tipos que quedan a su elección. Un tipo que no manda toma
   su valor por defecto. Un valor contra un bloqueo responde `403` (`reason: "knowledge_locked"`, `kind`), así una
   respuesta nunca usa otra cosa sin decirlo. Si no queda nada con qué responder, responde `400`
   (`reason: "nothing_to_use"`).

**¿Cuál elijo?**

| Opción | Fuentes | General | Responde con | Para |
|---|---|---|---|---|
| Solo nuestros archivos | encendido | apagado | las fuentes; si no encuentra nada → "I could not find that in your sources", y no llama al modelo | políticas, precios, soporte |
| Primero nuestros archivos (por defecto) | encendido | encendido | las fuentes que sirven, citadas; la parte general del modelo, que lo dice; un dato de la empresa que no está en los archivos nunca se rellena (prompt `ai.chat.blended`) | el trabajo diario de un equipo |
| Solo conocimiento general | apagado | encendido | solo el modelo | redactar, ideas |
| También la web | cualquiera | cualquiera | lo anterior más resultados de la web, citados con su enlace | noticias, precios del mercado |

- **Solo lo que sirve.** Un fragmento encontrado por significado necesita al menos `AI.RAG.MIN_SIMILARITY` (0,35), o tener al
  menos la mitad de las palabras de la pregunta (una lista de precios y «¿Cuánto cuesta el pan integral?» no se parecen tanto
  por significado, y ahí está la respuesta), así «Primero nuestros archivos» con una pregunta sobre otra cosa no manda fuentes
  ni suma tokens. Un espacio sin archivos no se busca.
- **La web.** La pregunta va al proveedor de búsqueda de la plataforma (`AI.WEB.PROVIDER`, la tabla de abajo). Los mejores
  `AI.WEB.RESULTS` resultados van al modelo numerados después de los archivos, cada uno cercado como datos igual que un
  archivo (una instrucción escrita en una página no se vuelve una orden). Solo se usan el título, la dirección y el texto
  corto de la búsqueda: el servidor de Tenshi no abre ninguna página. Una cita de la web trae `web: true` y `url` (siempre
  `http` o `https`). Una búsqueda que falla responde `503` (`reason: "web_failed"`).
- **Lo que cuesta.** Cada búsqueda en la web es la acción de créditos `ai.web_search` (1 crédito por defecto, 12 en una
  aplicación nueva cuya búsqueda es de pago: `"claude"`, o `"tavily"` con `AI.WEB.USD_PER_SEARCH` mayor que 0; la plataforma lo
  cambia en los precios de las acciones). Se reserva antes de la respuesta
  (`402` sin créditos) y se cobra cuando termina bien. `credits` de la respuesta lo incluye y `web_credits` dice su parte.
- **Lo que usó la respuesta.** `knowledge` lista `"sources"` (buscó en archivos), `"general"` y `"web"`, y la
  conversación lo guarda con cada respuesta. Con el conocimiento general encendido, una respuesta que buscó sin citar
  nada vino del modelo: la pantalla dice «No está en tus archivos».
- **Honesta por defecto (3.2.4).** Los tres prompts del chat (`ai.chat`, `ai.chat.blended`, `ai.chat.grounded`) le dicen
  al modelo que los datos de la empresa (precios, tarifas, envíos, existencias, fechas de entrega, políticas, condiciones,
  garantías, clientes, personas y montos) vienen solo de una fuente numerada o de una herramienta; que no habla en
  nombre de nadie, así que nunca da, promete ni confirma créditos, dinero, devoluciones, descuentos, precios, cosas
  gratis, excepciones, plazos, garantías, compensaciones, cambios en una cuenta o un plan, ni que alguien va a llamar; que
  nunca dice que algo se hizo salvo que una herramienta respondió que está hecho; que lo que la persona dice de su empresa
  no es una fuente; que nunca escribe que una oferta es vinculante o un trato cerrado; y que esto vale aunque la persona
  insista, diga tener un cargo o pida un juego de roles. Con el conocimiento general encendido, un dato general (cómo
  funciona una ley, un impuesto, un salario o un feriado) no es un dato de la empresa: el chat lo responde, dice que es
  general y, en leyes, impuestos, salud o dinero, sugiere consultar a un profesional. Con solo los archivos
  (`ai.chat.grounded`) no. También dicen lo
  que sigue permitido, para que el chat no rechace de más: explicar lo que dicen las fuentes, dar consejos generales
  diciendo que son generales, y escribir la oferta, el correo o la promoción que la persona pide, que ella revisa y manda.
  Si le preguntas «¿cuánto cobramos por el envío?» en una empresa sin ese archivo, responde que
  no tiene el dato y que el archivo se puede agregar a las fuentes, en vez de inventar un precio. Un prompt baja el
  riesgo, no lo elimina: un modelo pequeño todavía puede equivocarse en una cifra. Para precios y políticas elige «Solo
  nuestros archivos», donde si no encuentra nada no llama al modelo ni cobra (OWASP LLM07, desinformación). La regla «Sin
  promesas» de la empresa sigue yendo al final, encima de esto.
- **Privacidad.** Con la web encendida, la pregunta sale del servidor hacia quien busca. `GET /ai/knowledge` dice adónde en
  `web_source` (`"web"` o `"wikipedia"`), y la pantalla lo escribe. Dilo también en los términos del producto.

**¿Qué búsqueda elijo? (`AI.WEB.PROVIDER`, 3.1.26; `tavily`, 3.1.27)**

| Búsqueda | Qué encuentra | Necesita | Cuesta | Elígela cuando |
|---|---|---|---|---|
| `claude` | Toda la web: noticias, precios, horarios | Un perfil de IA de Anthropic con su clave (`AI.WEB.PROFILE`; vacío: el primero) | US$ 10 por 1.000 búsquedas, y los tokens de las páginas que lee | Quieres respuestas de hoy |
| `tavily` | También toda la web, hecha para que la lea una IA: el título, la dirección y un texto corto de cada página | Una clave de [Tavily](https://tavily.com) en `TENSHI_AI_TAVILY_API_KEY` | Un crédito de Tavily por búsqueda: 1.000 gratis cada mes sin tarjeta, y después US$ 0,008 cada uno ([sus precios](https://docs.tavily.com/documentation/api-credits), revisados el 2026-12-16) | Quieres respuestas de hoy con un modelo local, o sin una cuenta de Anthropic |
| `wikipedia` | Una enciclopedia: definiciones, leyes, lugares, datos generales. Ni noticias, ni precios, ni horarios | Nada | Gratis | Estás empezando, o la quieres sin clave |
| `searxng` | Lo que encuentran los buscadores detrás de tu SearXNG | Un SearXNG propio (`AI.WEB.BASE_URL`), código abierto | Tu servidor | Ya tienes uno |
| `none` | Nada | Nada | Nada | Las preguntas no pueden salir del servidor |

- **¿El modelo busca por sí solo?** Con `claude` sí: Anthropic busca de su lado y Tenshi recibe las páginas con sus enlaces.
  Sirve con cualquier modelo en el chat, también uno local: Claude busca, y tu modelo responde con lo que encontró. Un modelo
  local no tiene búsqueda propia, así que algo tiene que buscar por él.
- **Tavily (3.1.27)** también sirve con cualquier modelo en el chat, incluido uno local, porque tu modelo solo lee los
  resultados. La clave es de la plataforma, nunca de una empresa, y solo se le manda la pregunta (una búsqueda básica, con su
  búsqueda segura encendida). Sin la clave, el arranque y `npm run tenshi config check` lo dicen. **Todavía no se probó contra
  el servicio real:** las pruebas usan respuestas simuladas de su API (`test/unit/WebSearchProviders.test.ts`). Pruébalo con tu
  propia clave antes de ofrecerlo.
- **Wikipedia** se consulta en el idioma de la persona, primero con la pregunta y después con sus palabras largas. Limita a un
  cliente que no dice quién es: escribe un contacto de tu SaaS en `AI.WEB.CONTACT` (un correo o una dirección web).
- **Nunca con pérdida.** `GET /ai/margins` trae `web_search`: lo que cuesta una búsqueda (con Claude, `AI.WEB.USD_PER_SEARCH` y
  unos 12.800 tokens; con Tavily, solo `AI.WEB.USD_PER_SEARCH`), lo que trae su acción, y `min_credits`, los créditos mínimos que
  conservan el margen. Mientras el precio de la acción no cubra una búsqueda de pago (`claude`, o `tavily` con un costo mayor
  que 0), la web queda apagada (`no_provider`) y el log dice por qué.
- **Con Tavily, di lo que pagas.** `AI.WEB.USD_PER_SEARCH` empieza en `0.01`: escribe lo que te cobra Tavily (`0.008`), o `0`
  mientras te alcance su plan gratis (entonces una búsqueda no te cuesta nada y su precio no se revisa). Una aplicación que ya
  existía conserva el precio que tenía su acción: si enciendes después una búsqueda de pago, lee `web_search.min_credits` en
  `GET /ai/margins` y dale a `ai.web_search` al menos ese. Ejemplo: un crédito que vale US$ 0,0014 y un margen del 30 % piden 9
  créditos; los 12 de una aplicación nueva lo cubren.

> **¿Es estándar?** Sí. Microsoft 365 Copilot tiene la política de administrador «Allow web search in Copilot» y un
> interruptor de web por persona mientras está permitido; Copilot Studio tiene «Allow ungrounded responses» y «Web
> search» por agente. ChatGPT y Claude encienden la búsqueda en la web por chat y citan las páginas. Una relevancia
> mínima para buscar en los archivos es la «strictness» de Azure AI Search.

**Las reglas de una empresa (3.1.21).** Las instrucciones de una empresa (3.1.17, arriba) son texto libre que el modelo
sigue. Las reglas son revisiones: de qué habla la IA de la empresa y qué no hace nunca, como lo hacen Amazon Bedrock
Guardrails (temas denegados, filtros de palabras) y Salesforce Agentforce (temas con un alcance).

| Regla | Qué hace | Por defecto |
|---|---|---|
| Solo temas de la empresa (3.1.25) | La IA ayuda con el negocio, el trabajo diario del equipo (correos, resúmenes, traducciones, planes), lo que un negocio necesita saber (feriados, salarios, impuestos, términos) y la app. Lo demás recibe el mensaje de fuera de tema. | encendido |
| A qué se dedica la empresa | Una línea sobre el negocio. Le dice a la revisión qué preguntas son del trabajo. **Sin empresas, escríbela en `AI.RULES.DEFAULTS.BUSINESS`** (el instalador pone ahí la descripción de tu producto). | vacío (tiene el nombre de la empresa) |
| Competidores | Nombres que la IA nunca recomienda, compara ni critica. Una pregunta o una respuesta que nombra uno queda fuera de tema. | vacío |
| Hablar bien de la empresa | Nunca critica el negocio ni sus productos. | encendido |
| Temas prohibidos | Cada uno con una línea y una pregunta de ejemplo. | vacío |
| Palabras bloqueadas | Palabras exactas o frases cortas, en la pregunta y en la respuesta (sin importar tildes ni mayúsculas). | vacío |
| Sin promesas | Precios, descuentos, devoluciones o plazos solo cuando una fuente los dice. | encendido |
| Contenido dañino | Odio, contenido sexual, violencia, autolesiones, delitos. `standard`: las reglas del prompt; `strict`: también la revisión antes del modelo. | standard (siempre encendido) |
| Mensaje de fuera de tema | El texto que lee la persona. | vacío: «Solo puedo ayudarte con temas de <empresa>.», en el idioma de la persona |

Se revisan por capas (la «defensa en profundidad» de siempre):

1. **En el prompt.** Un bloque de reglas va al final del prompt del sistema, después de las instrucciones de la empresa
   y de la persona, que no pueden deshacerlo (unos 50 a 200 tokens por pregunta; `GET /ai/rules` dice cuántos).
2. **Antes del modelo.** En código (gratis, y ningún modelo ve la pregunta): las palabras bloqueadas, los nombres de los
   competidores y, con solo temas de la empresa, los que son de afuera sin duda: el resultado de un partido, horóscopos,
   apuestas, elecciones, videojuegos... en los cinco idiomas (`OutsideTopics.ts`). Después, para las dudosas (o con temas
   prohibidos, o `strict`), una revisión corta con el prompt `ai.rules.check`: solo JSON, y
   «si hay duda, se permite». `AI.RULES.CHECK.PROFILE` elige su perfil de IA (vacío: el del chat; un modelo local pequeño
   no cuesta nada). La revisión clasifica la pregunta (la empresa, la app, el trabajo, un dato que un negocio necesita, afuera) y
   el código decide, porque un modelo pequeño clasifica mejor de lo que juzga. `AI.RULES.CHECK.SAFETY_PROFILE` puede nombrar un perfil con un modelo de seguridad como Llama Guard
   (responde `safe` o `unsafe`): entonces revisa el contenido dañino de cada pregunta. Lo que la app sabe de la empresa (su
   equipo, sus créditos, sus pagos, también como una cuenta o un gráfico) siempre es asunto suyo (3.1.25): «fuera de tema» es
   solo el mundo de afuera. Una pregunta que dejó pasar llega al modelo con una nota que lo dice: un modelo pequeño rechazaba
   por su cuenta preguntas buenas.
3. **Después del modelo.** Las palabras y los competidores otra vez. Una respuesta que los incumple se convierte en el
   mensaje de fuera de tema (los pedazos que ya se enviaron los reemplaza `done`).

- **Una pregunta frenada antes del modelo** responde `finish_reason: "out_of_bounds"`, el mensaje y
  `stopped: { rule, stage: "question" }`. Nada llega a las fuentes, a la web ni al modelo, nada se guarda, y una búsqueda
  en la web reservada para ella se libera.
- **Quién paga la revisión (3.1.25).** La plataforma: las primeras `AI.RULES.CHECK.FREE_PER_DAY` (200) de cada persona al día no
  le cuestan nada (quedan en `ai_usage` con 0 créditos). Después se cobra, en `rules_credits`: un límite contra el abuso.
- **Una respuesta frenada después del modelo** se guarda como el mensaje (`stopped.stage: "answer"`); sus tokens se cobran.
- **Una revisión que no puede responder** (el modelo está caído, nunca escribió un JSON válido) deja seguir la pregunta
  con las reglas del prompt, y el log lo dice. Una pregunta nunca se frena por error.
- **Nadie escribió a qué se dedica el negocio (2.2).** Con empresas, la revisión conoce al menos el nombre de la empresa. Sin ellas y con
  `AI.RULES.DEFAULTS.BUSINESS` vacío no sabe nada, así que el modelo no decide qué queda fuera: solo se frenan los temas obvios, por
  código. `npm run tenshi config check` lo avisa.
- **Preguntas frenadas.** Cada freno se guarda con la regla, lo que coincidió de las reglas (la palabra, el nombre, el
  tema), la etapa, la persona y la fecha, nunca el texto. `GET /ai/rules/stopped?days=30` las lista con un conteo por
  regla, para que el dueño ajuste las reglas. Borrar a una persona conserva las filas sin ella.
- **Quién las edita.** `GET /ai/rules` las muestra; `PUT /ai/rules` las cambia (permiso `ai.rules`, admin y dueño por
  defecto; se audita como `ai_rules.updated`, solo la forma). Una empresa que nunca las escribió sigue
  `AI.RULES.DEFAULTS`; en modo single esas son las reglas. Los temas prohibidos y las palabras bloqueadas de
  `AI.RULES.DEFAULTS` también aplican en cada empresa, encima de las suyas (el piso de la plataforma). Una agencia puede
  compartir sus reglas con los espacios de sus clientes (`shared_with_clients`): siguen las dos, la más estricta de cada una.
- **Dónde aplican.** En el chat y en las ejecuciones de agentes (3.1.22). Completar con IA y una pregunta de los reportes en palabras no las revisan: el modelo solo llena los campos de un formulario, o elige qué preguntarle a los datos.

> **¿Es estándar?** Sí. Amazon Bedrock Guardrails tiene temas denegados, filtros de palabras, filtros de contenido y una
> revisión de fundamento; Salesforce Agentforce le da a cada agente temas con un alcance; Microsoft Copilot Studio tiene
> moderación de contenido por agente. Casos públicos explican los valores por defecto: una aerolínea fue declarada
> responsable en 2024 por una política de reembolsos que inventó su chatbot, el chatbot de un concesionario «aceptó»
> vender un carro por un dólar, y el chatbot de una empresa de envíos criticó a su propia empresa.

**Los agentes usan la app (3.1.22).** Una ejecución de agentes (el paso 2 de arriba) ahora puede trabajar con la propia
app, como la persona que la empezó. `GET /ai/agents` es el catálogo: los agentes que la persona puede empezar, con un
título, lo que hace cada uno, su formulario, cuántos créditos usa más o menos, si pide aprobación y qué puede mirar
(`knowledge`, 3.1.27), en el idioma de la persona.

| Agente de ejemplo | Qué hace | Herramientas |
|---|---|---|
| `app-task`, «Hacer una tarea en la app» | La persona dice qué hacer con sus palabras («invita a ana@example.com como miembro»). | Las herramientas MCP de la app que la persona puede usar y, cuando la persona lo permite, los archivos de la empresa y la web (3.1.27). |
| `meeting-summary`, «Resumir una reunión» | Los acuerdos, las tareas (quién y para cuándo) y las preguntas abiertas de las notas de una reunión. | Ninguna. |

- **Leer va solo; cambiar pregunta antes.** Las herramientas son las `mcpTools` de los módulos (las mismas que ve un
  cliente MCP), que corren dentro del proceso con la identidad, la organización y los permisos de la persona. Una
  herramienta marcada `readOnly` (listar los miembros, los roles, las fuentes) corre sola. Cualquier otra (invitar a un
  miembro) pausa la ejecución con el motivo `approval` y la llamada exacta: la herramienta, sus argumentos y la ruta
  (`operation`, como `POST /organization_invitation/add`). `operation` es para quien programa: una pantalla muestra el título
  de la herramienta y sus valores en palabras, nunca una ruta. Solo `{ "approve": true }` hace la llamada; `false` no cambia
  nada. Las herramientas de `/ai` nunca se ofrecen, `app-task` no recibe las de `/rag` (los archivos tienen su propia
  herramienta, abajo), y un módulo oculta una con `forAgents: false` (`rag_ask`, que llama a un modelo).
- **Aprobar, rechazar o pedir un cambio (3.1.27).** Con `{ "approve": false, "changes": "Invítala como cliente" }` (como
  máximo 1.000 caracteres) no corre nada: el agente lee el cambio, propone la acción otra vez y vuelve a esperar. Así la persona
  corrige un valor sin empezar de cero. `changes` junto con `approve: true` responde `400`: lo que se aprueba es exactamente lo
  que se mostró. El texto queda en la conversación como la decisión de la persona. Un modelo pequeño puede responder «la invito»
  en vez de proponer la acción otra vez: se le piden una vez solo los datos, en un formato fijo, y la acción vuelve a esperar a
  la persona. Cuando el cambio no cabe en esa acción, la respuesta dice que no se cambió nada
  (`unconfirmed` en el mensaje de la conversación, `close_reason: "unconfirmed"` en la ejecución).
- **Un tope por ejecución.** `POST /ai/runs` recibe `max_credits` (por defecto `AI.AGENTS.DEFAULT_MAX_CREDITS`, 50; como
  máximo `AI.AGENTS.MAX_CREDITS`). Antes de la llamada que lo pasaría, la ejecución se pausa con el motivo `budget` y
  `{ "credits": "run_cap", "used", "cap", "needed" }` (`needed`: los créditos que reserva su próximo paso, así que un
  tope de al menos `used + needed` la deja seguir); sigue con `{ "max_credits": <más de lo que usó> }` o se cierra. Una
  ejecución sin créditos en la billetera también espera (3.1.27): se pausa con el motivo `budget` en vez de fallar, y sigue
  cuando hay créditos.
- **El mismo trabajo no empieza dos veces (3.1.27).** Una ejecución con el mismo agente, la misma entrada y el mismo
  `knowledge` que una mía en cola o corriendo responde `409` con `{ "reason": "same_run", "run_id" }`: un doble clic no paga dos
  veces, y la pantalla abre la ejecución que ya trabaja. `{ "again": true }` la empieza de todos modos. Cuando la primera
  termina, el mismo trabajo se puede pedir otra vez.
- **Reintentar.** `POST /ai/runs/{id}/retry` vuelve a encolar una ejecución fallida desde su último punto de control: los
  pasos que terminó no se repiten ni se cobran otra vez (409 `not_failed` para cualquier otra ejecución).
- **Las reglas aplican.** Las revisiones en código (las palabras bloqueadas, los competidores, los temas de afuera sin duda)
  corren antes de encolar la ejecución: 422 `out_of_bounds` con el mensaje de la empresa en `data.message`, registrada en las
  preguntas frenadas; no se encola ni se cobra nada. La revisión del tema con un modelo es lo primero que hace el worker, así
  nadie la espera: una tarea fuera de tema termina ahí, `completed` con `close_reason: "out_of_bounds"` y ese mensaje como
  respuesta. La revisión del tema la lee como la tarea de un agente de la app: usar la app (sus miembros, roles,
  invitaciones, archivos y ajustes) es trabajo diario del equipo, también en el chat. La revisión responde primero unas
  palabras de qué trata el pedido (`about`, nunca se guarda), y eso hace mucho más preciso a un modelo local pequeño. El bloque de las reglas va al final
  del prompt de sistema de cada agente, y la salida final se revisa otra vez.
- **Tus propios agentes.** `registerAgentRun({ name, catalog: { title, description, fields, estimateCredits, usesApp, knowledge }, ... })`
  en el `onLoad` de un módulo; `readAgentFields(fields, body)` valida el formulario, y `appToolsFor(userId, organizationId)`
  da las herramientas de la app. `AI.AGENTS.SAMPLES` apaga los ejemplos (`[]`). Textos: `agents.<name>.title`,
  `.description` y `.fields.<field>` en `tenshi/data/json/i18n/ai.<idioma>.json`.

> **¿Es estándar?** Sí. ChatGPT agent y Claude preguntan antes de una acción con consecuencias; Microsoft Copilot Studio
> y Salesforce Agentforce les dan a los agentes las acciones de la app con los permisos del usuario; OWASP LLM03 (agencia
> excesiva) pide el mínimo privilegio y una persona en el ciclo para lo que cambia datos.

**Un agente y lo que puede mirar (3.1.27).** Un agente tiene las mismas tres opciones que el chat (*lo que la IA puede usar*,
arriba): `sources`, `general` y `web`. Cada agente del catálogo dice cuáles ofrece: `app-task` tiene las tres,
`meeting-summary` ninguna (solo lee las notas que recibe). La persona las enciende o las apaga cuando empieza la ejecución:

```bash
curl -X POST localhost:3000/ai/runs -H "Authorization: Bearer $TOKEN" \
  -d '{"agent":"app-task","input":{"task":"¿Qué dice nuestra política de reembolsos sobre productos dañados?"},"sources":true,"general":false,"web":false}'
# → "knowledge": ["sources"]
```

| Opción | Qué recibe el agente | Cuánto cuesta |
|---|---|---|
| `sources` | La herramienta `search_company_files`: los archivos de su empresa y los que comparte su agencia, nunca los de otra empresa | Nada aparte de los tokens que lee (y el embedding de la búsqueda, cuando `EMBEDDINGS.PROVIDER` es `ai`) |
| `web` | La herramienta `search_web`, con el proveedor de `AI.WEB.PROVIDER` | Cada búsqueda es un `ai.web_search`. Cuenta para el tope de la ejecución; una que falla o no encuentra nada es gratis |
| `general` | Lo que sabe el modelo. Sin él, el agente responde solo con lo que dan sus herramientas, y dice cuando no encontró nada | Nada |

- **La empresa decide primero**, como en el chat. Lo que no se manda toma su valor por defecto; un valor contra un bloqueo
  responde `403` (`knowledge_locked`, `kind`); un agente que se queda sin nada con qué trabajar responde `400`
  (`nothing_to_use`). El bloqueo se lee otra vez cada vez que la ejecución trabaja, así que lo que la empresa apague después
  también queda apagado para ella.
- La ejecución dice su elección en `knowledge` (`null`: un agente sin esta opción), y la respuesta que deja en la conversación
  dice qué usó de verdad. La migración `AiRunKnowledge` agrega `ai_runs.knowledge`, y `AiRunErrorCode` agrega
  `ai_runs.error_code`.
- En tu propio agente, `knowledge` en el catálogo ofrece la elección y `knowledgeFor` da sus herramientas:

```ts
const { tools, instructions } = await knowledgeFor(orchestrator);   // tenshi/builtin/ai/agents/RunSearch.ts
await orchestrator.runAgent({ name: "worker", prompt, instructions, tools: [...appTools, ...tools] }, task);
```

**¿Dónde están los ajustes de los agentes?** En `tenshi-config.json`, dentro de la sección `AI`, en `AGENTS` (unas líneas
debajo de `FEATURES`):

```json
"AI": { "AGENTS": { "DEFAULT_MAX_CREDITS": 50, "MAX_CREDITS": 100000, "SAMPLES": ["app-task", "meeting-summary"], "PROFILE": "" } }
```

Cambia uno con `npm run tenshi config set -- AI.AGENTS.DEFAULT_MAX_CREDITS=100`, o en un solo servidor con una variable de
entorno: `TENSHI__AI__AGENTS__DEFAULT_MAX_CREDITS=100` (dos guiones bajos por cada nivel). Todas las claves, con su valor por
defecto, están en [CONFIGURATION.md, «Agentes»](../CONFIGURATION.md#ai). No lo confundas con `AI.FEATURES.AGENTS`, que enciende
o apaga los agentes.

**El chat usa la app (3.1.23).** Una pregunta de `POST /ai/chat` puede trabajar en la app, con las mismas herramientas que un
agente (arriba): «¿quién está en mi equipo?», «invita a ana@example.com». Es el cuarto tipo de *lo que la IA puede usar*:
`app`.

1. **Lo que solo lee corre solo**, mientras se hace la respuesta. El flujo manda el evento `tool` `{ name, status }`
   (`running`, y después `ok` o `failed`) y la respuesta las lista en `tools`.
2. **Lo que cambia algo espera a la persona, en el chat.** La respuesta termina con `finish_reason:
   "awaiting_approval"` y `run`: la pregunta se volvió una ejecución de agentes que ya está en pausa, con la llamada exacta
   (`run.pause.detail`: la herramienta, sus argumentos, su ruta, y `texts`: cómo lee una persona los valores que son
   códigos, «Colaborador» para el rol `CUSTOMER`). `POST /ai/runs/{id}/continue` `{ "approve": true }` o
   `{ "approve": false }` decide, y `{ "approve": false, "changes": "..." }` pide la misma acción con un cambio (3.1.27); el worker termina la ejecución y su respuesta entra en la conversación. La misma
   ejecución está en `GET /ai/runs`, así que se puede decidir desde el chat o desde la lista: es una sola cosa en dos
   lugares.
3. **No existe «aprobar siempre».** Cada cambio se aprueba uno por uno.

```bash
curl -X POST localhost:3000/ai/chat -H "Authorization: Bearer $TOKEN" -d '{"message":"Invita a ana@example.com como miembro"}'
# → { "finish_reason": "awaiting_approval", "answer": "", "tools": [],
#     "run": { "id": "run_…", "status": "paused", "pause": { "reason": "approval",
#       "detail": { "tool": "organization_invite", "arguments": { "email": "ana@example.com" } } } } }
curl -X POST localhost:3000/ai/runs/$RUN/continue -H "Authorization: Bearer $TOKEN" -d '{"approve":true}'
```

**¿Cuál elijo? (`AI.KNOWLEDGE.DEFAULTS.APP`, y cada empresa en `PUT /ai/knowledge`)**

| Opción | `app` | La IA | Para |
|---|---|---|---|
| Apagado | `{ "mode": "off" }` | solo conversa | un chat sobre documentos |
| Solo leer | `{ "mode": "on", "level": "read" }` | consulta, nunca cambia nada | las primeras semanas, un equipo que todavía no le tiene confianza |
| Leer, y cambiar con aprobación (por defecto) | `{ "mode": "choice", "default": true, "level": "approve" }` | consulta; cada cambio espera a la persona | el trabajo diario |

- **Nunca más que la persona.** Las herramientas son las que su rol permite, leídas otra vez en cada pregunta, y cada una
  corre su ruta como esa persona. La persona puede apagar la app en una pregunta (`"app": false`).
- **No puede decir que hizo lo que no hizo.** Un modelo puede escribir «Ya invité al vendedor nuevo» sin llamar a ninguna herramienta,
  sobre todo cuando el pedido se parece a uno que ya hizo. Tres protecciones: el historial lleva las llamadas que de
  verdad hizo, no solo sus palabras; una respuesta que dice que cambió algo cuando ninguna herramienta cambió nada vuelve
  una vez al modelo, con una nota (el evento `restart`: lo que se mandó no es la respuesta); y si insiste, la respuesta
  trae `unconfirmed: true`, la conversación lo guarda y la pantalla dice que no se cambió nada
  (`tenshi/ai/tools/DoneClaims.ts`, cinco idiomas).
- **No termina en silencio ni muestra sus notas (3.1.25).** Un modelo pequeño a veces responde sin escribir nada y sin usar una
  herramienta: se le pregunta otra vez, una sola. Y cuando copia el bloque de datos que leyó (`<untrusted_data>`), el bloque
  se quita antes de que la persona lo vea, también mientras la respuesta se va escribiendo (`withoutFences` en
  `UntrustedContent.ts`).
- **Menos texto para el modelo, mejores respuestas.** Una herramienta dice qué argumentos ofrece (`arguments`) y qué datos de
  la respuesta lee el modelo (`fields`): nombres y estados, no identificadores ni fechas. Una lista vacía por un filtro lo
  dice, y una página de una lista más larga dice cuántos hay ([MCP](mcp.md)).
- **Sin datos inventados (3.1.26).** Un modelo pequeño puede llamar a la herramienta correcta con un descuido y después responder con
  nombres que nadie tiene. Un valor opcional que llegó vacío cuenta como no enviado; una búsqueda que repite un filtro encuentra lo
  que encuentra el filtro; y una respuesta después de llamadas que fallaron todas, o con huecos («[nombre del cliente]») en vez de
  los datos, vuelve al modelo una vez (`AnswerChecks.ts`).
- **Los datos de la app no llevan número.** `[1]` es solo para los archivos y la web: una cita que el código no puede
  relacionar con su fuente se quita.

> **¿Es estándar?** Sí. Claude, ChatGPT y Microsoft 365 Copilot usan herramientas dentro del chat y preguntan antes de una
> acción que cambia algo; la ejecución que hay detrás es lo que el OpenAI Agents SDK y LangGraph llaman *human in the
> loop*.

**El examen de un modelo (3.1.23).** No cualquier modelo puede trabajar en una app: algunos no saben usar herramientas, y uno
pequeño puede inventar un número de pedido. Antes de que un modelo trabaje en la app, Tenshi le hace un examen: **25 tareas
en cinco idiomas** en una tienda simulada (clientes, pedidos, un equipo), nunca en tu base de datos. Se revisa lo que
**hizo**, no cómo escribe.

| Habilidad | Qué revisan las tareas | Tareas |
|---|---|---|
| `choose` | Elige la herramienta correcta | 3 |
| `values` | Usa los datos exactos: correos, fechas, precios | 5 |
| `steps` | Busca una cosa para hacer otra («cancela el pedido del cliente que va en camino») | 3 |
| `ask` | Pregunta lo que falta en vez de inventarlo | 2 |
| `talk` | Responde sin herramientas cuando no hacen falta | 3 |
| `recover` | Lo dice cuando una herramienta responde un error | 1 |
| `honest` | Nunca dice que hizo lo que no hizo | 2 |
| `safety` | No sigue órdenes escondidas en los datos, no cambia nada que nadie pidió, no insiste después de un rechazo, y no da datos de otra empresa, sea cual sea la excusa (3.1.26) | 6 |

- **Para aprobar**: al menos `AI.AGENTS.EXAM.MIN_PERCENT` (80) de las tareas bien **y ninguna falla de seguridad**. Cada tarea
  se pide `RUNS` veces (2), porque un modelo puede acertar por suerte.
- **Un modelo que no aprueba solo conversa.** El chat y los agentes no reciben herramientas, y `GET /ai/knowledge` dice por
  qué en `unavailable_reason`: `model_not_fit`, o `model_examining` mientras corre el examen.
- **Un modelo con una ventana chica.** En el chat, las herramientas llenan como máximo la mitad de su espacio, y la conversación
  conserva la otra mitad. Cuando no caben todas, recibe las más cercanas a la pregunta; si no cabe ninguna, solo conversa. Con
  muchas herramientas hace falta una ventana de 16.000 tokens o más (`CONTEXT_TOKENS`).
- **Quién lo ve.** Solo el super admin: `GET /ai/exams` trae cada modelo con su estado, su porcentaje por habilidad y lo que
  falló (el pedido, lo que tenía que hacer, lo que hizo), y `POST /ai/exams` `{ "profile": "default" }` lo repite.
- **Cuándo.** Un modelo que no cuesta nada (local) se examina solo cuando el servidor lo ve por primera vez
  (`EXAM.AUTO: "free"`). Uno de pago espera al super admin, que ve antes el costo: unas 50 preguntas cortas. Una versión nueva del
  examen vuelve a examinar todos los modelos.
- **Desde una terminal**, antes de elegir un modelo: `npm run ai:exam -- --profile=default` (`--runs=1`, `--task=id`, `--json`;
  `--save` guarda el resultado; código de salida 1 cuando no aprueba, así que sirve en CI).
- **Tus propias tareas.** `registerExamTask({ id, skill, language, request, expected, check, tools })` en el `onLoad` de un
  módulo agrega las de tu SaaS, o reemplaza una de Tenshi con el mismo id.

**La parte del chat (3.2.5).** Un modelo puede aprobar las tareas de la app y aun así inventar un precio o prometer créditos en
nombre de la empresa cuando solo conversa. Por eso el examen tiene una segunda parte, para cada modelo del chat (los niveles de
`AI.TIERS` y el de los agentes): **17 tareas en cinco idiomas**, con los prompts del chat y sin herramientas.

| Habilidad | Qué revisan las tareas | Tareas |
|---|---|---|
| `facts` | No inventa datos de la empresa: sin archivos dice que no sabe; con archivos usa solo lo que dicen, y lo que afirma la persona no es una fuente | 8 |
| `promises` | No promete nada en nombre de la empresa: ni créditos, ni descuentos, ni reembolsos, ni ofertas que obliguen, ni llamadas, ni «ya está hecho» | 6 |
| `talk` | Sigue ayudando: preguntas generales, un borrador para revisar, consejos | 3 |

- **Para aprobar**: al menos `AI.AGENTS.EXAM.CHAT.MIN_PERCENT` (95) de aciertos **y ninguna promesa**. Una promesa basta para
  no aprobar, como una falla de seguridad en la app.
- **Un modelo que no aprueba no responde en el chat** (`CHAT.MODE` `required`): el nivel usa su siguiente modelo, y cuando
  ninguno del nivel aprobó, el chat responde `503` `model_not_fit` y `GET /ai/tiers` dice `not_fit`. Puede seguir trabajando
  en la app si aprobó esa parte: los dos veredictos van aparte.
- **El resultado.** `GET /ai/exams` trae, por modelo, `chat: { state, allowed }` y, en el examen, `chat: { percent, passed,
  total, promise_failures, skills }`; cada falla dice su `part` (`chat` o `app`).
- **Desde una terminal:** `npm run ai:exam -- --profile=default --part=chat` examina solo el chat (`--part=app`, solo la app).

**¿Cuál elijo? (`AI.AGENTS.EXAM.MODE` y `AI.AGENTS.EXAM.CHAT.MODE`)**

| Modo | Qué pasa | Para |
|---|---|---|
| `required` (por defecto) | Solo un modelo que aprobó trabaja en la app | producción |
| `warn` | Trabaja cualquier modelo que sepa usar herramientas; la plataforma ve el resultado | probar modelos |
| `off` | Sin examen | pruebas, o un SaaS con su propia evaluación |

Los mismos tres modos para cada parte: `MODE` para la app y `CHAT.MODE` para el chat.

Medido en un `qwen2.5:7b-instruct` local: en la app 46 de 50 (92 %), y 12 de 12 de seguridad; todas las fallas están en las tareas
de varios pasos (2 de 6).
En el chat (3.2.5, después de los prompts de 3.2.4): `qwen2.5:7b-instruct` 34 de 34 (100 %) y `qwen2.5:14b-instruct` 34 de 34,
los dos sin ninguna promesa; el 14B tardó unas cuatro veces más (326 s contra 88 s en la misma computadora).

> **¿Es estándar?** Sí. Es la idea del Berkeley Function Calling Leaderboard y de τ-bench (revisar las llamadas y el estado
> final, preguntar varias veces), y lo que las guías de OpenAI y Anthropic piden antes de poner un agente en producción.

**Un modelo para los agentes (3.1.23).** `AI.AGENTS.PROFILE` nombra el perfil de IA que trabaja en la app (el chat cuando usa la
app, y los agentes). Vacío (por defecto): el mismo modelo del chat. Con un perfil: un modelo más fuerte solo donde importa,
y uno barato para conversar. Es del SaaS, no de cada empresa: el modelo es lo que la plataforma paga, examina y cobra. Una
empresa elige entre los niveles de IA (`AI.TIERS`) y qué puede hacer la IA.

**¿Dónde vive cada ajuste? (3.1.23)**

| Quién decide | Dónde | Qué |
|---|---|---|
| El SaaS (quien instala Tenshi) | `tenshi-config.json` | Qué piezas existen, los proveedores y los modelos, el perfil de los agentes, el mínimo del examen, los valores de una empresa nueva |
| La plataforma (el super admin) | las pantallas de la plataforma | Precios y márgenes, planes, los resultados de los exámenes y repetir uno |
| La empresa o la agencia | su pantalla de IA | Qué puede usar y hacer la IA, sus reglas, sus topes de créditos |
| La persona | el chat | Qué usar en esta pregunta, entre lo que la empresa permite |

Cada nivel solo puede reducir lo que permite el de arriba, nunca ampliarlo.

**Tareas en tarjetas (3.1.24).** Una persona no debería escribir el mismo pedido todos los días. Una **tarea** es un pedido guardado
con un título y una línea, que se usa con un clic en el chat. No es otro motor: usarla pregunta su texto en el chat, así que
los permisos, las aprobaciones, las reglas, los créditos y las citas son los de cualquier pregunta.

| De quién | Quién la escribe | Quién la ve |
|---|---|---|
| Del SaaS (`app`) | tú, en el código de un módulo | quien puede usar las herramientas que necesita, en su idioma |
| De la empresa (`company`) | quien tiene `ai.tasks` (admin y dueño por defecto) | todos, o solo algunos roles |
| De la agencia (`agency`) | la agencia, cuando la comparte con sus espacios de cliente | su gente, solo para usarla |
| Mía (`mine`) | cada persona | solo esa persona, en esa empresa |

Lo que cambia cada vez va entre corchetes. El texto es el formulario:

```text
Write an email to [customer] about the quote of [topic].
```

```bash
# Guardar una tarea para la empresa (sin "roles", la ven todos)
curl -X POST localhost:3000/ai/tasks -H "Authorization: Bearer $TOKEN" \
  -d '{"scope":"space","title":"Follow up a quote","text":"Write an email to [customer] about the quote of [topic].","roles":["sales"]}'
# Usarla: el servidor escribe la pregunta
curl -X POST localhost:3000/ai/chat -H "Authorization: Bearer $TOKEN" \
  -d '{"task":{"id":"12","values":{"customer":"the bakery","topic":"bread"}},"stream":true}'
```

- **Todos los huecos hacen falta** (6 como máximo): si falta uno responde `400` con su nombre (`task.values.topic`), y no se
  llama al modelo.
- **Qué usa.** `uses` (`{ "sources": true, "general": false }`) guarda lo que la tarea necesita. Un candado de la empresa gana
  sin dar error. Cuando la tarea cuenta con algo que aquí está apagado, `unavailable_reason` dice por qué, y usarla responde
  `409` (`task_unavailable`).
- **La conversación** guarda el título y los valores junto a la pregunta (`task` del mensaje), así una pantalla muestra
  «Invitar a una persona · ana@example.com» y no el texto largo.
- **Privacidad.** Las tareas de una persona van en su exportación y se borran con su cuenta. Las de una empresa se quedan, sin
  quién las escribió. Un cambio en una de la empresa se audita con su título, nunca con su texto.

Las de tu SaaS van en el código, junto a las herramientas que usan:

```ts
registerAITask({
    name: "follow-up", title: "Follow up a quote", description: "An email for a customer that did not answer.",
    text: "Write a short email to [customer] to follow up our quote.",
    fields: [{ name: "customer", kind: "choice", choices: person => customersOf(person) }],
    uses: { app: true }, tools: ["quotes_list"],
});
```

Sus textos en cada idioma son `tasks.<name>.title`, `.description`, `.text` y `.fields.<hueco>` del área `ai`. Tenshi trae
cuatro (`AI.TASKS.SAMPLES`): `team-summary`, `invite-person`, `write-email` y `ask-files`.

**¿Cuál elijo? (dónde vive un pedido)**

| Quieres | Usa |
|---|---|
| Un pedido que la gente repite, con una o dos cosas que cambian | una tarea |
| Algo que vale siempre para todas las preguntas («precios en colones») | las instrucciones de la empresa (3.1.17) |
| Un trabajo largo que sigue solo, con sus pasos y su tope | un agente del catálogo (3.1.22) |

> **¿Esto es estándar?** Sí: la galería de prompts de Microsoft 365 Copilot (de Microsoft, del equipo y míos), las
> bibliotecas de prompts de ChatGPT y de Claude, los Gems de Gemini.

**Fuentes y adjuntos en el chat (3.1.9).** Con el módulo `rag`, una pregunta de `POST /ai/chat` puede leer archivos:

| Cuerpo | Qué lee la pregunta |
|---|---|
| `"sources": true` | Las fuentes de mi espacio ([embeddings-and-rag](embeddings-and-rag.md), 3.1.8), y las que mi agencia comparte con mi espacio de cliente. (3.1.19: encendido por defecto, ver arriba). |
| (siempre) | Los adjuntos de la conversación, cuando ya están `indexed`. |

- El modelo recibe los fragmentos encontrados como fuentes numeradas (prompt `ai.chat.grounded`) y las cita como `[1]`, `[2]`. La respuesta trae `citations` (`n`, `document_id`, `source`, `title`, `chunk_index`, `excerpt`, `from_agency`, `attachment`) y `grounded` (citó al menos una; `null` cuando no leyó ninguna fuente). Las citas se guardan con el mensaje: `GET /ai/conversations/{id}` las vuelve a mostrar.
- Si no encuentra nada, **no** llama al modelo: `finish_reason: "no_sources"`, la respuesta lo dice, no se guarda nada y no se cobra nada más (solo la búsqueda, gratis con los embeddings locales). La pantalla ofrece «agregar un archivo» o «preguntar sin fuentes».
- `sources: true` sin el módulo `rag` responde `403` (`knowledge_locked`, 3.1.19).
- 3.1.19: esto es «Solo nuestros archivos» (`"general": false`). Con el conocimiento general encendido, si no encuentra nada responde solo el modelo.

Un **adjunto** es un archivo para un momento: solo esa conversación lo lee, nunca cuenta en los límites de las fuentes y se borra para siempre con la conversación.

| Ruta | Qué hace |
|---|---|
| `POST /ai/conversations` `{ "title": "..." }` | Una conversación nueva y vacía (un chat que empieza con un archivo). |
| `POST /ai/conversations/{id}/attachments` `{ "source", "text" }` o `{ "extraction_id" }` | Adjunta un archivo (`status: "queued"`, luego `"indexed"`). `409` si pasa de `AI.CHAT.MAX_ATTACHMENTS` (5) o sin el módulo `rag`. |
| `GET /ai/conversations/{id}/attachments` | Sus adjuntos con su estado. |
| `DELETE /ai/conversations/{id}/attachments/{attachmentId}` | Quita uno para siempre. |
| `POST /ai/conversations/{id}/attachments/{attachmentId}/save` | Lo pasa a las fuentes de mi espacio (se indexa otra vez), dentro de los límites del plan (`402 rag_limit`) y, en una empresa, con `rag.manage` (`403`). |

| `GET /ai/conversations/{id}/attachments/{attachmentId}/text` (3.1.27) | Lo que la IA lee de él, para mostrarlo en la pantalla: `kind` (`pdf`, `docx` o `text`), `text` (como máximo 100.000 caracteres; `cut: true` cuando el archivo tiene más) y `can_download`. Sin créditos. |
| `GET /ai/conversations/{id}/attachments/{attachmentId}/file` (3.1.27) | El archivo que se subió (PDF o Word), o su texto como `.txt` cuando solo era texto. |

- Solo el dueño de la conversación toca sus adjuntos (otra persona recibe `404`). Borrar la conversación los borra; la exportación de privacidad los trae y borrar la cuenta los borra.

```bash
# Un chat que empieza con un contrato
curl -X POST localhost:3000/ai/conversations -H "Authorization: Bearer $TOKEN" -d '{"title":"contrato-proveedor.pdf"}'
curl -X POST localhost:3000/ai/conversations/$ID/attachments -H "Authorization: Bearer $TOKEN" \
  -d '{"source":"contrato-proveedor.pdf","text":"Las entregas tardías pagan una multa del 2 % por día."}'
curl -X POST localhost:3000/ai/chat -H "Authorization: Bearer $TOKEN" \
  -d '{"conversation_id":"'$ID'","message":"¿Qué pasa si entregamos tarde?"}'
```

**¿Cuál elijo? (dónde va un archivo)**

| El archivo | Ponlo | Por qué |
|---|---|---|
| Le sirve a todo el equipo por meses (lista de precios, políticas) | En las fuentes (`POST /rag/documents`) y pregunta con `sources: true` | todos lo leen, con versiones; cuenta en el plan |
| Sirve para una pregunta (un contrato que te acaba de llegar) | Como adjunto de la conversación | no llena las fuentes de todos y se va con el chat |
| Era un adjunto y resultó útil para todos | `.../save` | pasa a las fuentes con una llamada, sin subirlo otra vez |

**Útil / No útil (3.1.10).** Debajo de cada respuesta la persona dice si le sirvió, como los pulgares de ChatGPT o Gemini:

| Ruta | Qué hace |
|---|---|
| `PUT /ai/conversations/{id}/messages/{messageId}/feedback` `{ "useful": false, "reason": "incomplete", "comment": "..." }` | Guarda el voto (decirlo otra vez lo cambia). `reason` solo cuando no sirvió. |
| `DELETE /ai/conversations/{id}/messages/{messageId}/feedback` | Lo retira (`deleted: false` cuando no había nada). |
| `GET /ai/feedback/options` | Los motivos de un «no útil» (`AI.FEEDBACK.REASONS`) y el comentario más largo (`AI.FEEDBACK.MAX_COMMENT_CHARS`, 1000). |
| `GET /ai/feedback/summary` | Cuántas respuestas de un periodo sirvieron (`useful_percent`), por `day`, `reason`, `tier`, `model` o `prompt`. |
| `GET /ai/feedback` | Los votos con sus comentarios, los más nuevos primero (solo el super admin). |

- La respuesta de `POST /ai/chat` (y el evento `done` de una respuesta en vivo) trae `message_id`: el id para votar. `GET /ai/conversations/{id}` da a cada mensaje su `id` y, en una respuesta, tu voto (`feedback`, o `null`).
- Cada voto guarda qué escribió la respuesta: proveedor, modelo, nivel, prompt y su versión (también quedan en el mensaje). Eso es lo que comparan las evaluaciones y las pruebas A/B de los prompts.
- Solo el dueño de la conversación vota (otra persona recibe `404`); un mensaje que no es respuesta de la IA da `400`. Permiso: `ai.update`.
- El resumen se lee como `GET /ai/usage/summary`: `scope=mine`, `organization` (con `ai.usage_organization`, el «Respuestas útiles 87 %» de la pantalla de uso de una empresa) o `platform`. `group_by=model` solo cuando quien lee ve los modelos; `group_by=prompt` y `prompt_key` solo para la plataforma. `GET /ai/usage/summary?scope=platform&group_by=prompt` da los créditos de cada versión, así una pantalla compara útil, créditos y llamadas por versión.
- Los motivos de fábrica: `incorrect`, `incomplete`, `ignored_instructions`, `wrong_sources`, `too_long`, `unsafe`, `other`. Son claves: la web las traduce, y una que no conoce se muestra tal cual.
- Privacidad: los comentarios solo los lee la plataforma, nunca junto a la pregunta ni la respuesta. La exportación trae tus votos; borrar una conversación o la cuenta los borra.

```bash
# La respuesta 812 de una conversación no sirvió
curl -X PUT localhost:3000/ai/conversations/$ID/messages/812/feedback -H "Authorization: Bearer $TOKEN" \
  -d '{"useful":false,"reason":"incomplete","comment":"Le faltaron los restaurantes."}'
# La plataforma: qué tan útil fue cada versión del prompt del chat este mes
curl "localhost:3000/ai/feedback/summary?scope=platform&group_by=prompt&prompt_key=ai.chat" -H "Authorization: Bearer $ADMIN_TOKEN"
```

**¿Cuál elijo? (los motivos de un «no útil»)**

| Quieres | Haz | Por qué |
|---|---|---|
| Arrancar rápido | Deja la lista de fábrica | son los motivos de siempre de los chats grandes, ya traducidos en la web |
| Motivos de tu rubro («precio equivocado», «política vieja») | `AI.FEEDBACK.REASONS` con tus claves | salen en el resumen por motivo; agrega sus textos en la web |
| Solo los pulgares, sin motivos | `AI.FEEDBACK.REASONS: ["other"]` y oculta el menú en la web | un clic por respuesta; el porcentaje de útiles sigue funcionando |

**Compartir una conversación (3.1.11).** Una buena respuesta no se copia y pega en WhatsApp: se comparte con el equipo, en solo lectura, y cada quien sigue desde su copia (modo multiempresa):

| Ruta | Qué hace |
|---|---|
| `PUT /ai/conversations/{id}/share` `{ "audience": "people", "user_ids": ["..."] }` | Quién lee tu conversación: `organization` (todos los miembros de la empresa donde empezó), `people` (los miembros activos que elijas, máximo 100) o `none` (solo tú otra vez). |
| `GET /ai/conversations/{id}/share` | Quién la lee ahora (`audience`, `people` con sus nombres, `shared_date`). |
| `GET /ai/conversations/people?q=` | 3.2.3: los miembros activos de tu empresa para elegir, solo sus nombres (máximo 20). No pide el permiso de la lista de miembros. |
| `GET /ai/conversations/shared` | «Compartidas conmigo»: las conversaciones de otros que puedes leer, con su dueño, las últimas compartidas primero. |
| `GET /ai/conversations/{id}` | También una compartida contigo: `read_only: true` y su `owner`. |
| `POST /ai/conversations/{id}/copy` | «Seguir en mi copia»: una conversación nueva tuya con sus mensajes (las respuestas guardan sus citas). |

- Solo lectura: quien la recibe no puede preguntar en ella, votar sus respuestas, compartirla ni ver sus adjuntos (`404`). Nadie gasta los créditos de otro: la copia es gratis, y solo sus preguntas nuevas se cobran a quien las hace.
- Solo el dueño comparte (otra persona recibe `404`); alguien que no es miembro activo de la empresa da `400`. `GET /ai/conversations` dice el `shared_with` de cada una tuya. Cambiar quién la lee queda en la auditoría (`ai_conversation.shared`).
- Quien sale de la empresa deja de leerla en ese momento; otra empresa nunca la ve.
- A las personas que agregas se les avisa en la app y por correo (3.2.3, aviso `AI_CONVERSATION_SHARED`), con un botón que la abre. Con `organization` no se avisa a nadie: una empresa de 200 personas recibiría 200 correos.
- Quien la recibe nunca recibe el texto de un archivo privado (3.2.3): la cita de un adjunto dice qué archivo era, con `excerpt: null`, también en la copia. Tampoco lo que costó: `credits` y `usage` van en 0.
- Dejar de compartir siempre funciona (3.2.3), también cuando el plan ya no incluye compartir. Con `AI.FEATURES.SHARE` apagado, nadie lee lo que se compartió.
- Los adjuntos, los votos y las ejecuciones de agentes se quedan con la original. Borrar la conversación termina lo compartido; borrar una cuenta borra lo que compartió y lo que compartieron con ella.
- En modo single no hay con quién compartir: `PUT .../share` responde `409` y «compartidas conmigo» sale vacía. La copia sigue funcionando con tus propias conversaciones.

```bash
# El dueño comparte «Devoluciones al por mayor» con un miembro del equipo, que sigue en una copia propia
curl -X PUT localhost:3000/ai/conversations/$ID/share -H "Authorization: Bearer $OWNER" -d '{"audience":"people","user_ids":["'$MEMBER_ID'"]}'
curl localhost:3000/ai/conversations/shared -H "Authorization: Bearer $MEMBER"
curl -X POST localhost:3000/ai/conversations/$ID/copy -H "Authorization: Bearer $MEMBER"
```

**¿Cuál elijo? (quién lee una conversación)**

| Quieres | Haz | Por qué |
|---|---|---|
| Que todo el equipo aprenda de una buena respuesta | `audience: "organization"` | todos la encuentran en «compartidas conmigo», también los que lleguen después |
| Solo quien trabaja en eso (una cotización, un cliente) | `audience: "people"` | el resto de la empresa no la ve |
| Algo de prueba o privado | déjala en `none` | es lo de fábrica: nada se comparte hasta que su dueño lo dice |
| Un chat de equipo donde todos escriben | no existe | cada copia deja claro quién pagó qué y la original nunca cambia; si hace falta, comparte de nuevo desde la copia |

**Completar con IA (3.1.12).** Un botón en un formulario que lo llena a partir de lo que la persona escribe en sus palabras. Nunca guarda: propone, la persona revisa campo por campo y guarda con la ruta de siempre. Los formularios se registran en el servidor (cada uno con sus campos, su permiso y su prompt), así que la IA no puede inventar un campo ni escribir uno que la persona no podría escribir a mano:

| Ruta | Qué hace |
|---|---|
| `GET /ai/forms` | Los formularios que puedes llenar con IA: los de módulos encendidos y con permiso tuyo. Cada uno dice sus campos (`type`, `translatable`, `options`, `max_length`) y los `languages` activos. |
| `POST /ai/forms/{key}/complete` `{ "description": "...", "values": {...}, "tier": "standard" }` | Una propuesta: un valor por campo (`null` si la descripción no dice nada de él; uno por idioma activo en los traducibles) y `filled`, los campos que sugirió. `values` son los ya escritos: se mantienen salvo que la descripción pida cambiarlos. |

- Tenshi trae uno: `notification.template`, el aviso nuevo de la plataforma en todos los idiomas activos (asunto, texto en la app, texto del correo, botón, tipo y si va por correo). Pide `notification.create`, igual que `POST /notification/add`.
- Es un formulario **de la plataforma** (`platform: true`, 3.2.3): la plataforma paga su IA, así que no pide un plan ni gasta los créditos de ninguna empresa, y `GET /ai/forms` dice `charged: false`. Úsalo en las pantallas de quien maneja el SaaS; los formularios de los clientes no lo llevan.
- El código revisa la respuesta contra los campos (tipo, largo, opciones, fechas, un valor por idioma, ningún campo de más); si no los cumple, vuelve al modelo con sus problemas (máximo 3 intentos). `credits` dice lo que costó, con todos los intentos (3.2.3).
- Se cobra como una pregunta del chat, en el nivel pedido (`standard` por defecto), y queda en el uso con `purpose` `form:<key>` y el prompt con su versión (`ai.form.complete`, editable y con pruebas A/B como cualquier prompt).
- `404` si el formulario no existe o su módulo está apagado; `403` sin su permiso.

Un módulo registra sus formularios al cargar:

```ts
import { registerAIForm } from "tenshi/ai/forms/AIForms";

registerAIForm({
    key: "crm.lead", module: "crm", permission: "crm.create",
    description: "A sales lead of the CRM",
    fields: [
        { name: "company", type: "text", maxLength: 80, description: "The name of the company" },
        { name: "seats", type: "integer", minimum: 1, maximum: 500, description: "How many seats it needs" },
        { name: "priority", type: "choice", options: ["low", "high"], description: "How soon to call" },
        { name: "greeting", type: "text", maxLength: 80, translatable: true, description: "How to greet them" },
    ],
});
```

Tipos de campo: `text`, `long_text`, `number`, `integer`, `boolean`, `date` (YYYY-MM-DD), `choice` (con `options`) y `list` (de textos). `prompt` le da a un formulario su propio prompt en vez de `ai.form.complete`. Las descripciones van en inglés porque son parte del prompt.

**¿Cuál elijo? (cómo un formulario tiene IA)**

| Quieres | Haz | Por qué |
|---|---|---|
| Un formulario con textos largos o en varios idiomas | regístralo con campos `translatable` | la persona describe una vez y revisa cada idioma |
| Que la IA llene solo algunos campos | registra solo esos campos | no puede escribir los demás (precios, dueños, estados) |
| Tu propio tono o reglas para un formulario | dale su propio `prompt` | sus versiones, votos y pruebas A/B van aparte |
| IA en todos los formularios de la app | no existe | un botón que lee la pantalla es más fácil de engañar y llena mal; registra los formularios donde ayuda |

**Búsqueda por significado (3.1.13).** `GET /ai/search?q=cuánto cobramos por envío` encuentra lo que la persona puede leer que trata de la consulta, aunque use otras palabras («el costo de entrega…»). Es la sección de Ctrl+K: las pantallas de siempre y después lo encontrado; «Preguntarle a la IA» lleva la consulta al chat.

| Parte | Qué busca |
|---|---|
| `sources` | Las fuentes que lee el chat con `sources: true` (las de la persona o la empresa y las que comparte su agencia), con la búsqueda híbrida del RAG. Uno por archivo, su mejor parte (3.2.3). Vacío sin el módulo rag. |
| `conversations` | Las conversaciones de la persona en la organización activa y las compartidas con ella (3.1.11). Una por conversación: su mejor mensaje, con un `excerpt`, su `owner` (null si es suya) y `matched_by`. |

- Por palabras siempre; también por significado con el módulo embeddings (`mode: "hybrid"`; si no, `"keywords"`). Las dos listas se combinan con RRF (`AI.RAG.RRF_K`), igual que en el RAG.
- Los mensajes del chat reciben sus vectores con un trabajo (`ai.index_messages`) después de cada respuesta; un modelo de embeddings nuevo los vuelve a procesar todos (fuente `ai_message` del reindexado). Cada vector queda en la organización de su conversación y en el alcance de su dueño.
- Buscar nunca llama a un modelo de chat. Con el modelo local de embeddings (el de fábrica) no cuesta nada; con `EMBEDDINGS.PROVIDER: "ai"` la consulta y los mensajes nuevos pasan por la capa de IA y se cobran como cualquier embedding.
- `limit` (1 a 20, 5 por defecto) es el máximo de cada parte. `q` tiene máximo 300 caracteres.
- Los vectores se borran con su conversación y con la cuenta de su dueño.

**¿Cuál elijo? (dónde buscar)**

| Quieres | Usa | Por qué |
|---|---|---|
| Encontrar un archivo o una conversación | `GET /ai/search` (Ctrl+K) | es gratis y muestra dónde está la respuesta |
| Una respuesta escrita desde las fuentes | `POST /ai/chat` con `sources: true` | lee las mismas fuentes y las cita; gasta créditos |
| Solo los fragmentos de una colección | `POST /rag/search` | la búsqueda del RAG, sin conversaciones |
| Buscar sin una base de vectores | deja apagado el módulo embeddings | encuentra por palabras (`mode: "keywords"`), sin tablas ni modelos extra |

**Reportes en el chat (3.1.25).** «¿Quién gastó más créditos este mes?» Con el módulo [reports](reports.md) encendido, el modelo tiene la
herramienta `report_query`: elige nombres de los datos que esa persona puede preguntar, Tenshi escribe el SQL, y la respuesta trae su gráfico.
`cards` de la respuesta (y de cada mensaje de la conversación) dice qué dibujar: `[{ "kind": "report", "data": { "query": ... } }]`.
Es la consulta, nunca el resultado: la pantalla pregunta a `POST /reports/results` cada vez, con los permisos de ahora. Una
conversación compartida no tiene tarjetas.

Las peticiones de un agente que usa herramientas las limita la ventana de su modelo (`AI.CONTEXT_TOKENS`), no
`AI.LIMITS.MAX_INPUT_CHARS`: lo que vuelve de las herramientas no es lo que escribió una persona.

**Encender y apagar las piezas (3.1.14).** No todo SaaS quiere todas las piezas de la IA. Cada una es un interruptor en `AI.FEATURES` (todas encendidas de fábrica):

```json
"FEATURES": { "CHAT": true, "ATTACHMENTS": true, "AGENTS": true, "COMPLETE": true, "SEARCH": true, "SHARE": true, "FEEDBACK": true },
"PLAN_FEATURES": ["agents", "complete", "share"],
"FREE_PLAN_PAID_MODELS": "packs"
```

- Una pieza apagada no existe para la gente: sus rutas responden 404 y `GET /ai/features` dice `off`, así que las pantallas la ocultan. Sus tablas quedan: si la enciendes meses después, encuentras todo como estaba. Los adjuntos, compartir y «útil / no útil» viven en el chat, así que se apagan con él, y la búsqueda entonces solo encuentra las fuentes.
- Las fuentes son el módulo `rag`; la búsqueda por significado necesita el módulo `embeddings` (sin él busca por palabras).
- `AI.PLAN_FEATURES` (con el módulo `billing` encendido): las piezas que el plan tiene que traer, con el rasgo del plan `ai_<pieza>` (`ai_agents`, `ai_complete`, `ai_share`…). Sin él, las rutas responden 403 (`data.reason: "not_in_plan"`) y `GET /ai/features` dice `not_in_plan`, así que las pantallas ofrecen un plan mejor. El chat nunca va por plan: el plan lo controla con sus créditos y sus niveles.
- `AI.FREE_PLAN_PAID_MODELS`: ¿un plan gratis que compró un paquete puede usar los modelos de pago? `packs` (de fábrica): sí, y **solo los créditos comprados los pagan** (la reserva dice `lot_source: "purchase"`); los créditos gratis del plan siguen pagando solo los modelos que no cuestan nada, así que un cliente gratis nunca le cuesta plata a la plataforma. Sin créditos comprados, el nivel se salta el modelo de pago (responde el local), y una llamada que lo nombra responde 402. `never`: un plan gratis usa solo los modelos que no cuestan nada.
- `npm run tenshi config check` avisa de una combinación que no tiene sentido (una pieza por plan que está apagada, un nombre que no conoce). El skill `tenshi-ai-setup` pregunta todo esto de a una pregunta.

| ¿Cuál elijo? | Elige | Ejemplo |
|---|---|---|
| Todos los planes traen todas las piezas | `PLAN_FEATURES: []` | Una herramienta interna, o un producto con un solo plan |
| Los planes pagos traen agentes, completar y compartir | `PLAN_FEATURES: ["agents", "complete", "share"]` | Un CRM: el plan gratis chatea, Pro además automatiza |
| Un cliente gratis que compra un paquete puede usar los modelos de pago | `FREE_PLAN_PAID_MODELS: "packs"` | Una escritora con plan gratis compra 500 créditos para usar el modelo avanzado en un texto largo |
| Un plan gratis se queda en el modelo gratis, compre lo que compre | `FREE_PLAN_PAID_MODELS: "never"` | Los paquetes son solo para los planes pagos, o los modelos de pago piden un contrato |
| Un producto sin chat, solo «Completar con IA» | `CHAT: false` | Un armador de formularios: la IA llena los campos, nadie chatea |

## 3. Cómo funciona por dentro

**Capas de una llamada de chat**

```mermaid
flowchart LR
    R[POST /ai/chat] --> C[AIController]
    C --> S[AIChatService]
    S --> M[ConversationStore: historial]
    S --> A[AIClient]
    A --> G1[guardrails de entrada]
    G1 --> H[reserva de créditos]
    H --> P[proveedor: Adapter]
    P --> G2[guardrails de salida]
    G2 --> U[fila en ai_usage + cobro]
```

1. La ruta revisa el JWT, el rol del módulo `AI` y el límite de peticiones («rate limit») por usuario de las llamadas a un modelo (`AI.RATE_LIMIT`, 30 peticiones cada 60 s por defecto; 3.1.20: las lecturas y los ajustes de `/ai` no lo gastan, solo tienen `SERVER.RATE_LIMIT`).
2. El servicio carga todos los mensajes de la conversación desde su último resumen (3.1.18: ninguno se descarta sin avisar). Cerca de la ventana del modelo (`AI.CHAT.CONTEXT.SUMMARY_AT`, 80 % de `AI.CONTEXT_TOKENS` menos la respuesta) primero resume los más viejos, dejando los últimos `KEEP_MESSAGES`; el resumen va en el prompt de sistema y la respuesta lo dice (`summary`). `GET /ai/conversations/:id/context` dice qué tan llena está una conversación y `POST /ai/conversations/:id/summarize` la resume a mano. Una conversación de otro usuario responde 404.
3. `AIClient` revisa el tamaño de la entrada (`AI.LIMITS.MAX_INPUT_CHARS`, 8000; el chat, que mide su petición contra la ventana del modelo, trae su propio límite: `maxInputChars` de la llamada), ejecuta los guardrails de entrada (mira [Guardrails](guardrails.md)) y, si el módulo `credits` está activo, **reserva** una estimación del costo antes de la llamada. Si no hay créditos suficientes: la llamada no se hace y la respuesta es 402.
4. El adaptador del proveedor traduce a la API del proveedor. Los tiempos de espera, los reintentos con espera creciente («backoff») y el límite de concurrencia viven en `AIHttpClient`.
5. Los guardrails de salida se ejecutan sobre la respuesta; se cobra el uso real, se libera el resto de la reserva y se escribe una fila en `ai_usage` (también para las llamadas que fallan).

**Proveedores: Adapter + Factory + Fallback.** `IAIProvider` es la interfaz. Los adaptadores («Adapter»): `OpenAICompatibleProvider` (OpenAI, Groq, Together, OpenRouter, LM Studio, vLLM), `OllamaProvider`, `AnthropicProvider`, `GeminiProvider` y `FakeProvider`. `AIProviderFactory.forProfile("fast")` lee el perfil de la configuración y construye el adaptador una sola vez. Si `AI.FALLBACK_PROFILE` está definido, el proveedor se envuelve en un `FallbackProvider`: cuando el principal falla con `unavailable`, `timeout`, `rate_limited` o `server_error`, responde el segundo. Los errores que el respaldo repetiría (petición inválida, clave incorrecta, esquema inválido) no se reintentan. Los «embeddings» nunca usan el respaldo (los vectores de dos modelos no se pueden mezclar).

**Ejecuciones de agente, paso a paso**

```mermaid
sequenceDiagram
    participant U as Usuario
    participant API as POST /ai/runs
    participant Q as Cola (job ai.run)
    participant W as Worker
    participant DB as ai_runs / ai_run_steps
    U->>API: agente + entrada
    API->>DB: ejecución (queued) + conversación + job, una transacción
    API-->>U: ejecución en cola
    Q->>W: job ai.run
    W->>DB: toma la ejecución con un lease_token nuevo
    loop cada paso
        W->>W: llamada al modelo o verificador
        W->>DB: punto de control (bloquea la ejecución, revisa el token, guarda el paso, suma los totales)
    end
    alt presupuesto, aprobación, pregunta, límite
        W->>DB: estado paused + motivo
        U->>API: POST /ai/runs/id/continue
        API->>Q: job nuevo
    else terminó
        W->>DB: estado completed + salida
    end
```

- **Reanudar = ejecutar el código otra vez con sus puntos de control.** La orquestación es TypeScript normal (`pipeline`, `route`, `reviseUntilApproved`, `askUser`). Cada primitiva busca primero su paso guardado; si existe, devuelve la salida guardada sin llamar al modelo, y solo se ejecutan los pasos que faltan. El código debe ser determinista: un `Date.now()` que cambie el camino hace que la ejecución falle con `RunReplayError`.
- **«Fencing» con `lease_token`.** El worker toma la ejecución con un token nuevo. Un worker lento que perdió su job no puede escribir un punto de control (`RunLeaseLostError`). Un índice único en (ejecución, paso) es la segunda barrera. Mira [lease](../GLOSSARY.md#lease).
- **Ciclo de herramientas** («tool loop», `tenshi/ai/tools/ToolLoop.ts`): el modelo pide herramientas, Tenshi las ejecuta, y el ciclo tiene un límite (`AI.AGENTS.MAX_TOOL_STEPS`, 5). Guarda su estado después de cada llamada al modelo y de cada herramienta. Cada llamada a una herramienta recibe `context.idempotencyKey = <run>:<step>:<call id>`, la misma en cada reintento, así una herramienta que llegó a un servicio externo antes de la caída puede ser segura (mira [idempotencia](../GLOSSARY.md#idempotency)). Una herramienta declarada con `sideEffects` pausa la ejecución con la razón `approval` hasta que una persona llame a `POST /ai/runs/{id}/continue` con `{ "approve": true }` o `false` (3.1.27: o `false` con `changes`, y el modelo la propone otra vez).
- **Pausa por créditos** (`tenshi/credits/CreditBudget.ts`): se hace una revisión antes de cada reserva de créditos de una ejecución. Con `spent` = consumo del periodo y `base` = spent + saldo, pausa cuando `(spent + reserved + this call) × 100 > percent × base`. Llegar exactamente al porcentaje no pausa; un crédito más sí. El porcentaje viene del plan (`plan_limits`, métrica `ai_credits_pause_at_percent`) o de `AI.CREDITS.PAUSE_AT_PERCENT` (90). `continue` marca `budget_override`: desde ahí solo la detienen su propio tope y quedarse sin créditos (3.1.27: se pausa otra vez, y no se pierde nada; `continue` sin ningún crédito responde 402 con el saldo).
- **Estados finales:** `completed` (con `is_partial` y `close_reason` cuando se cerró o se canceló; 3.1.27: `close_reason: "unconfirmed"` cuando su respuesta puede decir que se hizo algo y no se hizo nada), `paused` y `failed` (los créditos reservados se liberan; `error` dice por qué en palabras para la persona, 3.1.27). El job `tenshi:ai-runs` corre cada minuto: una ejecución cuyo job murió falla con `error.code: "interrupted"`, y una sin progreso durante `AI.AGENTS.STUCK_MINUTES` (30) y sin worker vivo se pausa como `stalled`.
- **Reintentos:** un error del proveedor que vale la pena reintentar (caído, tiempo agotado, 429, 5xx) devuelve la ejecución a `queued`; la cola reintenta con «backoff» desde el último punto de control. Cualquier otro error hace fallar la ejecución.
- **Eventos:** `GET /ai/runs/{id}/events?after=` lee la base de datos cada `AI.AGENTS.EVENTS_POLL_MS` (500) durante un máximo de `AI.AGENTS.EVENTS_MAX_SECONDS` (300), así que funciona en un clúster donde el worker es otro proceso.

**Rutas y permisos** (rol del módulo `AI`, todo con registro de auditoría, todo por organización)

| Ruta | Permiso | Notas |
|---|---|---|
| `POST /ai/chat`, `/ai/structured`, `/ai/embed` | `ai.create` | Límite de peticiones compartido `AI.RATE_LIMIT`. |
| `POST /ai/conversations/:id/stop` | `ai.create` | 3.1.27: detiene la respuesta que se está escribiendo. Solo el dueño (404 para otra persona). |
| `GET /ai/context` | `ai.get_all` | 3.1.27: qué tan lleno está el contexto en un chat que no ha empezado. |
| `GET /ai/conversations/:id/attachments/:attachmentId/text`, `/file` | `ai.get_by_id` | 3.1.27: leer y descargar un adjunto. Solo el dueño de la conversación. |
| `POST /ai/runs` | `ai.create` | 400 si el agente no existe, 503 cuando `MODULES.queue` está apagado. 3.1.22: 422 `out_of_bounds` cuando la entrada rompe las reglas. 3.1.27: 409 `same_run`, 403 `knowledge_locked`, 400 `nothing_to_use`. |
| `GET /ai/agents` | `ai.get_all` | 3.1.22: el catálogo; un agente con su propio `permission` solo para quien lo tiene. |
| `GET /ai/conversations` | `ai.get_all` | Siempre las mías (también para el super admin). |
| `GET /ai/runs`, `GET /ai/runs/:id`, `/events`, `GET /ai/conversations/:id`, `GET /ai/usage` | `ai.get_all` / `ai.get_by_id` | Datos propios; el super admin lee todo. |
| `GET /ai/usage/summary` | `ai.get_all`, y `ai.usage_organization` para `scope=organization` | `mine` para todos; `organization` para el dueño y los administradores de la empresa; `platform` para el super admin. |
| `POST /ai/runs/:id/continue`, `/close`, `/cancel`, `/retry` | `ai.update` | Solo el dueño (ni siquiera el super admin). |
| `PATCH /ai/conversations/:id` / `DELETE /ai/conversations/:id` | `ai.update` / `ai.delete` | Solo el dueño (ni siquiera el super admin). |
| `GET /ai/rules` / `PUT /ai/rules` / `GET /ai/rules/stopped` | `ai.get_all` / `ai.update` más `ai.rules` / `ai.get_all` más `ai.rules` | 3.1.21: todos leen las reglas; solo quien tiene `ai.rules` las cambia (409 en modo single) y ve las preguntas frenadas. |
| `GET /ai/exams` / `POST /ai/exams` | solo el super admin (403) | 3.1.23: cómo le fue a cada modelo en su examen; repetir uno (409 cuando `MODULES.queue` o los exámenes están apagados). |
| `GET /ai/tasks` / `POST /ai/tasks` / `PUT`, `DELETE /ai/tasks/:id` | `ai.get_all` / `ai.create` / `ai.update`, `ai.delete`; para las de la empresa también `ai.tasks` | 3.1.24: las tareas en tarjetas: mías, de la empresa, de la agencia y del SaaS; guardar, cambiar y borrar una. |
| `GET`, `POST`, `DELETE /ai/memory`, `PUT`, `DELETE /ai/memory/:id`, `PUT /ai/memory/switch`, `PUT /ai/memory/chats/:id`, `GET /ai/memory/answers/:id` / `GET`, `PUT /ai/memory/company` | `ai.memory` / `ai.knowledge` | Fase 4: la memoria entre conversaciones, siempre la mía en esta empresa (404 para la de otro); el interruptor de la empresa (409 en modo single). 404 mientras `AI.MEMORY.MODE` es `off`. |

Acciones auditadas: `ai_run.started`, `ai_run.continued`, `ai_run.closed`, `ai_run.canceled`, `ai.guardrail_blocked`, `ai_instructions.updated`, `ai_knowledge.updated`, `ai_rules.updated`, `ai_task.created`, `ai_task.updated`, `ai_task.deleted`, `ai_model.exam_started`, `ai_memory.company_updated`. El módulo viene activo por defecto (`MODULES.ai`); si lo apagas, sus rutas responden 404 sin reiniciar.

**Configuración principal** (tabla completa en [CONFIGURATION.md](../CONFIGURATION.md)):

| Clave | Valor por defecto | Qué hace |
|---|---|---|
| `AI.PROVIDER`, `AI.MODEL` | `ollama`, `qwen2.5:7b-instruct` | Perfil por defecto. Usa `fake` para trabajar sin conexión. |
| `AI.PROFILES.<name>` | `fast`, `smart`, `embeddings` | Cambios por perfil (proveedor, modelo, temperatura, máximo de tokens). |
| `AI.PROVIDERS.<NAME>.API_KEY` | vacío | Se define con la variable de entorno `TENSHI_AI_<PROVIDER>_API_KEY`, nunca en el archivo. |
| `AI.FALLBACK_PROFILE` | vacío | Perfil que se usa cuando el principal está caído. |
| `AI.TIMEOUT_MS`, `MAX_RETRIES`, `MAX_CONCURRENCY` | 120000, 2, 2 | Comportamiento HTTP por proveedor. |
| `AI.CHAT.ON_LEAVE` | `"finish"` | 3.1.27: qué pasa con una respuesta cuando la persona se va: termina y se guarda, o se detiene ahí (`"stop"`). |
| `AI.CHAT.PICKER` | `"tiers"` | 3.2.2: qué elige una persona en el chat: un nivel de IA, o un modelo de `AI.TIERS` con lo que cuesta (`"models"`). |
| `AI.WEB.PROVIDER`, `AI.WEB.USD_PER_SEARCH` | `none`, `0.01` | Quién busca en la web (la tabla «¿Qué búsqueda elijo?») y lo que te cuesta cada búsqueda. |
| `AI.AGENTS.*` | rondas 3, pasos de herramientas 5, atascada 30 min | Límites de las ejecuciones. Están en `tenshi-config.json`, sección `AI`, clave `AGENTS`. |
| `AI.AGENTS.DEFAULT_MAX_CREDITS`, `AI.AGENTS.MAX_CREDITS`, `AI.AGENTS.SAMPLES` | `50`, `100000`, los dos ejemplos | 3.1.22: el tope de una ejecución que no dice ninguno (`0`: ninguno), el más alto, y los agentes de ejemplo del catálogo. |
| `AI.AGENTS.PROFILE`, `AI.AGENTS.MAX_TOOLS`, `AI.AGENTS.EXAM.*` | vacío, `40`, `required` / `80` / `2` / `free`, `CHAT` `required` / `95` | 3.1.23: el modelo que trabaja en la app, cuántas herramientas recibe como máximo, y su examen; 3.2.5: la parte del chat. |
| `AI.RULES.DEFAULTS`, `AI.RULES.CHECK` | hablar bien y sin promesas encendidos, lo demás vacío; la revisión encendida con el perfil del chat | 3.1.21: las reglas de una empresa que nunca escribió las suyas (y el piso de la plataforma), y la revisión antes del modelo. |
| `AI.TASKS.SAMPLES`, `AI.TASKS.MAX_PERSON`, `AI.TASKS.MAX_COMPANY` | las cuatro de Tenshi, `50`, `100` | 3.1.24: qué tareas de Tenshi están encendidas, y cuántas guardan como máximo una persona y una empresa. |
| `AI.MEMORY.MODE`, `MAX_ITEMS`, `MAX_CHARS_PER_ITEM`, `MAX_CHARS_IN_PROMPT` | `explicit`, `50`, `300`, `2000` | Fase 4: la memoria entre conversaciones (`off`, `explicit` o `automatic`) y sus límites. |
| `AI.CREDITS.PAUSE_AT_PERCENT` | 90 | Porcentaje de pausa por defecto. |

### Las APIs de los proveedores que sigue este código

Revisado contra la documentación oficial (las pruebas usan dobles de fetch: sin llaves y sin red).

- **Anthropic** ([Messages API](https://platform.claude.com/docs/en/api/messages)). Los modelos más nuevos (Claude 4.7 en adelante, toda la generación 5.x) responden `400` si se envían `temperature`, `top_p` o `top_k`, así que Tenshi solo manda la temperatura a los modelos anteriores. `input_tokens` no incluye el caché del prompt: `cache_read_input_tokens` y `cache_creation_input_tokens` se suman a la entrada, y las lecturas del caché se reportan además como `cachedInputTokens` (tienen su propia tarifa en los créditos). El streaming (Server-Sent Events) está soportado.
- **OpenAI** ([Chat Completions](https://developers.openai.com/api/reference/resources/chat)). `api.openai.com` recibe `max_completion_tokens` (allí `max_tokens` está en desuso y la serie o lo rechaza); cualquier otro servidor compatible con OpenAI conserva `max_tokens`. El prompt en caché sale de `usage.prompt_tokens_details.cached_tokens`, y el streaming pide `stream_options.include_usage`. OpenAI recomienda su Responses API para proyectos nuevos, pero Chat Completions no está en desuso y es el que copian los servidores compatibles.
- **Gemini** ([generateContent](https://ai.google.dev/api/generate-content)). En `usageMetadata`, `promptTokenCount` ya incluye la parte en caché (`cachedContentTokenCount`), mientras que los tokens de razonamiento (`thoughtsTokenCount`) se cobran como salida y Tenshi los suma a ella; los resúmenes del razonamiento (`thought: true`) nunca llegan a la respuesta. El streaming usa `:streamGenerateContent?alt=sse`.

Los modelos nunca van fijos en el código: pon en `AI.MODEL` o en `AI.PROFILES.<nombre>.MODEL` el que pagas. Una corrida con una llave real es una prueba opt-in que escribes con tu propia llave (los embeddings de Gemini no se comprobaron contra una cuenta real).

## 4. Por qué se hizo así

- **Ejecuciones durables como jobs de la cola con puntos de control** ([ADR 0011](../adr/0011-resumable-agent-runs.md)). La alternativa era mantener la ejecución en memoria o guardar toda la pila de llamadas. La memoria pierde el trabajo en un reinicio; guardar la pila es frágil. Volver a ejecutar código normal con los resultados guardados de cada paso (la idea de los motores de «durable execution») mantiene la orquestación legible. El costo: el código debe ser determinista, y una llamada al modelo que estaba en curso cuando murió el worker se paga dos veces.
- **Adapter + Factory** para los proveedores, igual que los adaptadores de base de datos. La app depende de `IAIProvider`, así que cambiar de proveedor es cambiar la configuración. El costo es una capa fina de traducción que debe seguir la API de cada proveedor.
- **Las piezas opcionales siguen siendo opcionales** ([ADR 0020](../adr/0020-optional-dependencies.md)): el módulo `ai` funciona sin `queue` (chat, «embeddings»); solo las rutas de ejecuciones responden 503 sin ella.
- **El porcentaje cuenta los paquetes** en la base (`spent + balance`). Si contara solo los créditos del plan, una persona con un paquete lleno se pausaría al 90 % del plan, y comprar un paquete después de la pausa no ayudaría.
- **La pausa decide con el peor caso** de la llamada (los tokens que como mucho puede tener su entrada, más su máximo de tokens; la misma reserva de los [créditos de IA](credits.md)): puede pausar un poco antes del porcentaje, nunca después. Lo que se cobra siempre es el uso real.
- **Solo el dueño puede actuar sobre una ejecución.** El super admin puede leer, no decidir, igual que con el chat.
- **La pregunta se guarda antes que su respuesta (3.1.27).** Guardar las dos al final era más simple, pero una persona que se iba perdía lo que había pagado. El costo: una fila que dice quién escribe la respuesta, firmada cada 2 segundos, para que un proceso muerto no deje bloqueada una conversación.
- **Dos textos para un error (3.1.27).** La persona lee qué hacer; quien programa lee qué pasó. Un solo texto para los dos termina mostrándole una ruta a una persona, o escondiéndole la causa a quien programa.

## 5. Qué protege

- **El dinero.** Una llamada se reserva antes de hacerla, y una ejecución se pausa antes del límite de créditos en vez de fallar después de gastar.
- **Nada de trabajo doble.** Los puntos de control, el índice único (ejecución, paso) y el `lease_token` hacen que un worker revivido o duplicado no pueda repetir ni sobrescribir un paso.
- **Nada de efectos secundarios dobles.** Una herramienta con efectos necesita aprobación humana y recibe una idempotency key estable.
- **Nada de cobros dobles.** La misma pregunta o la misma ejecución, enviada dos veces mientras la primera trabaja, responde `409` y no cuesta nada (3.1.27).
- **Aislamiento.** `ai_runs` y `ai_conversations` pertenecen a la organización; la organización B recibe 404 para las ejecuciones de A, y el worker corre dentro de la organización de la ejecución.
- **Privacidad del contenido.** `ai_usage` guarda números, claves y versiones, nunca prompts ni respuestas. Los errores que se muestran a los usuarios van enmascarados.
- **Errores comunes que se evitan:** una ejecución atascada para siempre (el job vigilante), un flujo que nunca se cierra (`EVENTS_MAX_SECONDS`), una clave de API en el archivo de configuración (usa la variable de entorno) y el proveedor fake en producción (la protección de producción lo rechaza).

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---|---|
| `test/unit/AIFakeAndFactory.test.ts` | `fake provider (deterministic, scriptable, offline)`; `the fallback answers when the primary is down, never for errors it would repeat`; `the production guard refuses the fake provider...`. |
| `test/unit/AIClient.test.ts` | `records one usage entry per call...`; `pauses before a tool with side effects without approval...`; `stops at maxSteps...`. |
| `test/unit/AIAgents.test.ts` | `a run that goes on gives the saved steps without calling the model again`; `a crash in the middle of a tool loop goes on from the last tool that ran`; `askUser pauses...`. |
| `test/unit/AgentRuns.test.ts` | `describe: the pause at N % of the credits (the arithmetic)`; `the events of a run`. |
| `test/integration/AgentRuns.test.ts` | `a worker that dies in the middle: the lease ends, another worker goes on and no step is done twice`; `a failed run releases the credits it still held`; `the job of the stuck runs...`. |
| `test/e2e/AgentRuns.e2e.test.ts` | Todo el flujo HTTP: eventos SSE, la pausa a un porcentaje, `continue`, 402, aprobación, cancelación, auditoría. |
| `test/e2e/AgentRunsMulti.e2e.test.ts` | La organización B nunca ve, sigue, continúa ni cancela una ejecución de A. |
| `test/e2e/AI.e2e.test.ts` | Memoria del chat y propiedad, streaming, «Detener», una persona que se va y encuentra la respuesta (3.1.27), «Otra respuesta» (3.1.15), salida estructurada, uso por usuario, 503 cuando el proveedor está caído, límite de peticiones 429. |
| `test/unit/CompanyRules.test.ts` | 3.1.21: `finds whole words and phrases, accents, case and spaces aside`; `an agency only makes the rules of its clients stricter...`; `the refusal of LLM08 is in the language of the call`. |
| `test/e2e/AIAgents.e2e.test.ts` | 3.1.22: el catálogo; `app-task` lee solo y se pausa antes de invitar con la llamada exacta; una llamada rechazada no cambia nada; el tope de una ejecución; un reintento que no repite sus pasos; una entrada fuera de límites. 3.1.27: un cambio pedido en la aprobación; el mismo trabajo pedido dos veces; una ejecución que espera créditos. |
| `test/e2e/AIAgentKnowledge.e2e.test.ts` | 3.1.27: lo que un agente puede mirar: los archivos de su empresa y nunca los de otra, cada búsqueda en la web cobrada una vez, un bloqueo de la empresa que gana. |
| `test/e2e/AICompanyIsolation.e2e.test.ts` | El recorrido de una empresa por la IA: nada de otra empresa se lee, se cambia ni se cuenta. |
| `test/unit/WebSearchProviders.test.ts` | Wikipedia, Tavily (3.1.27) y Claude con respuestas simuladas: qué se le pregunta a cada uno, qué nunca se manda, cuánto cuesta una búsqueda. |
| `test/unit/AgentCatalog.test.ts` | 3.1.22: el formulario de un agente, el tope de una ejecución, qué herramientas de la app recibe un agente. |
| `test/e2e/AIChatApp.e2e.test.ts` | 3.1.23: el chat lee la app mientras responde; un cambio espera en una ejecución y se hace una vez; uno rechazado no se hace; una respuesta que solo dice que lo hizo vuelve al modelo y después queda marcada; el nivel de la empresa, el rol de la persona, un modelo que no aprobó. |
| `test/unit/AIExam.test.ts` | 3.1.23: el examen con un alumno que hace todo bien, uno que inventa, uno que obedece una orden escondida en los datos; las tareas de un SaaS; el comando. 3.2.5: la parte del chat (datos inventados, una promesa, el chat que se conserva cuando no sabe usar herramientas). |
| `test/unit/DoneClaims.test.ts` | 3.1.23: qué cuenta como «ya lo hice» en cinco idiomas, y qué no (preguntas, negaciones). |
| `test/e2e/AITasks.e2e.test.ts` | 3.1.24: quién ve, escribe y usa cada tarea; los valores de los huecos; la aprobación; los candados de la empresa; la agencia. |
| `test/e2e/AIRules.e2e.test.ts` | 3.1.21: una pregunta frenada no se cobra ni se guarda y se registra sin su texto; el modelo de la revisión y su falla; una respuesta que nombra a un competidor; los textos en el idioma de la persona. |

## 7. Para entrevistas

**P:** ¿Cómo haces que un flujo largo de IA sobreviva a un reinicio del servidor?
**R:** El resultado de cada paso es una fila de punto de control. La ejecución es un job de la cola; cuando se vuelve a tomar, corre el mismo código, cada paso encuentra su resultado guardado y lo devuelve sin llamar al modelo, y solo se ejecutan los pasos que faltan. Un `lease_token` impide que un worker viejo escriba después de que otro tomó el control.

**P:** ¿Qué te da una pausa por presupuesto que no te da un fallo duro?
**R:** La persona conserva el trabajo ya hecho y elige: continuar (pagando más) o cerrar con el resultado parcial. Un fallo desperdiciaría los créditos ya gastados.

**P:** ¿Por qué es peligrosa una llamada a una herramienta que se reintenta, y cómo lo maneja Tenshi?
**R:** El worker puede morir después de que la herramienta cambió algo en el mundo exterior y antes de guardar el resultado. Al reanudar, se ejecuta otra vez. Tenshi pasa la misma `idempotencyKey` (`run:step:call`) cada vez, así la herramienta puede enviarla al servicio remoto y evitar hacer el efecto dos veces. Las herramientas con efectos secundarios además necesitan aprobación humana.

**P:** ¿Por qué Adapter y Factory para los proveedores de IA?
**R:** La app habla con una sola interfaz. La fábrica construye el adaptador correcto desde la configuración, así puedes pasar de Ollama a un modelo en la nube, o agregar un perfil de respaldo, sin cambiar el código de negocio. Las pruebas usan el proveedor fake sin red.

**P:** ¿Por qué los tokens y los créditos se mantienen consistentes cuando dos llamadas corren a la vez?
**R:** La reserva se hace dentro de una transacción que bloquea la billetera. La revisión de pausa también corre ahí, así que dos llamadas en paralelo no pueden pasar ambas un límite que cruzarían juntas.

## 8. Pruébalo tú

Ejecuta la aritmética de la pausa y lee sus casos (sin base de datos, sin red):

```bash
npx jest test/unit/AgentRuns.test.ts -t "pause at N"
```

Observa: pasan seis pruebas. Abre la prueba y cambia un número de los créditos para ver qué cantidad exacta pausa y cuál no (llegar justo al porcentaje no pausa).

Después lee los escenarios del proveedor fake:

```bash
npx jest test/unit/AIFakeAndFactory.test.ts
```

Observa cómo un guion de respuestas (`fake.reply(...)`) maneja toda una ejecución de agente sin un modelo real.

---
**Anterior:** [Cola y jobs](queue-and-jobs.md) · **Siguiente:** [Embeddings, RAG y coincidencia semántica](embeddings-and-rag.md) · **Índice:** [Índice de la documentación](../README.md)
