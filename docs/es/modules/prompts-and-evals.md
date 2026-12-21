# Prompts y evals

> **Módulos cubiertos:** `prompts` (el registro y sus rutas de admin), con los evals de `ai` (`tenshi/ai/evals`, `npm run evals`)
> **Nivel:** intermedio  ·  **Tiempo de lectura:** 14 min
> English: [original](../../en/modules/prompts-and-evals.md)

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

Un **prompt** es el texto que le dice a un modelo cómo comportarse. En un producto real lo cambias seguido, y un cambio pequeño puede hacer que las respuestas mejoren o empeoren. Si el prompt es un string dentro del código, cada cambio es un despliegue y nadie puede decir qué redacción produjo qué respuesta.

El **registro** guarda cada prompt como **versiones** en la base de datos: creas un borrador, lo publicas, lo pruebas con un porcentaje de usuarios (**A/B**), cambias a él o vuelves atrás en un solo paso (**rollback**). Cada llamada de IA registra la versión que usó. Los **evals** son la otra mitad: un archivo de casos de ejemplo con las respuestas esperadas, y un comando que puntúa una versión del prompt con ellos, para que cambies un prompt con números y no con corazonadas.

## 2. Un ejemplo pequeño y completo

Todas las respuestas son reales. El rol admin gestiona los prompts; cambiar qué versión está en vivo necesita el permiso aparte `prompts.publish`.

**Paso 1: crea un prompt y su primer borrador.** Una plantilla usa `{{name}}` (el valor se escapa, porque puede venir de un usuario) y `{{{company}}}` (crudo: un valor que controla tu código).

```bash
curl -X POST http://localhost:3000/prompts \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "key": "support.reply", "description": "Reply of the support assistant" }'

curl -X POST http://localhost:3000/prompts/support.reply/versions \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "template": "You help {{name}} of {{{company}}}. Be brief.", "temperature": 0.2, "notes": "First version" }'
```

La segunda llamada responde (el borrador):

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 39,
    "version": 1,
    "status": "draft",
    "source": "admin",
    "template": "You help {{name}} of {{{company}}}. Be brief.",
    "variables": [ { "name": "name", "raw": false }, { "name": "company", "raw": true } ],
    "model": null,
    "temperature": 0.2,
    "output_schema": null,
    "notes": "First version",
    "content_hash": "a94ff6191e7ce0d43d3aab06254ad07c9ebc31ced8238034639ffbe9d5e629c9",
    "created_by": "055b5498-d1c3-4b9f-8b7b-211cd8625d51",
    "published_by": null,
    "published_date": null,
    "created_date": "2026-11-30T00:23:28.000Z",
    "updated_date": null
  },
  "info": "The draft was created: publish it with POST /prompts/:key/versions/:version/publish"
}
```

| Campo | Significado |
|---|---|
| `version` | 1, 2, 3... por prompt. |
| `status` | `draft` (editable), `published` (congelada) o `archived`. |
| `source` | `admin` (hecha por una persona) o `seed` (leída de un archivo). |
| `variables` | Las que se encuentran en la plantilla. `raw: true` para `{{{x}}}`. |
| `output_schema` | JSON Schema opcional cuando el prompt debe responder JSON. |
| `content_hash` | SHA-256 del contenido: la comprobación de integridad (sección 3). |
| `created_by_name`, `published_by_name` | Solo en `GET /prompts/:key` (3.2.3): quién la escribió y quién la publicó, por su nombre. `null` para Tenshi mismo o una cuenta sin nombre. |

**Paso 2: publícala.** `POST /prompts/support.reply/versions/1/publish` la convierte en la versión activa (`"active_version": 1`, `"previous_version": null`). Desde ese momento queda congelada. Si intentas cambiarla:

```bash
curl -X PUT http://localhost:3000/prompts/support.reply/versions/1 ... -d '{ "template": "Changed" }'
```

```json
{
  "status": { "id": 17, "message": "Conflict", "http_code": 409 },
  "data": null,
  "info": "The version 1 of \"support.reply\" is published: a published version is never edited, create a new version"
}
```

**Paso 3: una segunda versión, probada con el 25 % de los usuarios.** Publícala con `{ "activate": false }` (publicada pero no en vivo) y luego inicia el experimento:

```bash
curl -X PUT http://localhost:3000/prompts/support.reply/experiment \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "version": 2, "percent": 25 }'
```

```json
{
  "data": {
    "key": "support.reply",
    "active_version": 1,
    "previous_version": null,
    "experiment": { "version": 2, "percent": 25, "flag": null },
    "versions": [ { "version": 2, "status": "published", "...": "..." }, { "version": 1, "status": "published", "...": "..." } ]
  },
  "info": "The A/B test started"
}
```

¿Cuántos usuarios reciben la versión 2? Un conteo real con 100 usuarios, llamando al registro dos veces por cada uno:

```json
{ "of_100_users": { "active": 74, "experiment": 26 }, "same_user_same_version": true }
```

Cerca de 25, y **el mismo usuario recibe siempre la misma versión** (el grupo sale de un hash de la llave del prompt y el usuario, igual que los feature flags).

**Paso 4: cambia y vuelve atrás.** `POST /prompts/support.reply/activate` con `{ "version": 2 }` da `active_version: 2, previous_version: 1` y termina el experimento. `POST /prompts/support.reply/rollback` da `active_version: 1, previous_version: null`: de vuelta en un solo paso.

**Paso 5: mira el texto final sin llamar a un modelo.** `POST /prompts/support.reply/render` con `{ "variables": { "name": "<Owner> & co", "company": "THE BAKERY" } }`:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "key": "support.reply",
    "version": 1,
    "variant": "active",
    "origin": "database",
    "text": "You help &lt;Owner&gt; &amp; co of THE BAKERY. Be brief.",
    "model": null,
    "temperature": 0.2,
    "output_schema": null
  },
  "info": "The prompt was rendered (no model was called)"
}
```

`{{name}}` se escapó (`&lt;Owner&gt;`), `{{{company}}}` pasó tal cual. Una variable que falta da un 400 claro, nunca un hueco vacío:

```json
{ "status": { "id": 6, "message": "Validations Error", "http_code": 400 }, "data": null, "info": "The prompt needs a value for: company" }
```

**Paso 6: evals, dos versiones con los mismos casos.** Un dataset es un archivo JSON (`evals/priority.json`) con el prompt que se prueba, las métricas y los casos:

```json
{
  "name": "priority",
  "prompt": "support.classify",
  "min_cases": 10,
  "metrics": [ { "name": "priority", "type": "exact", "field": "priority", "threshold": 0.8 } ],
  "cases": [
    { "id": "a1", "input": "Urgent: pay the bill", "expected": { "priority": "high" } },
    { "id": "b1", "input": "Water the plants", "expected": { "priority": "low" } }
  ]
}
```

(En la corrida real hay diez casos: cinco urgentes, cinco tranquilos.) Corriendo la versión 1 sola en modo CI:

```bash
npm run evals -- priority --ci --version=1
```

```
Dataset priority (10 cases, at least 10 to conclude): prompt support.classify v1 (database)
  priority (exact): 60.0% [30.0% .. 90.0%] n=10 threshold 80.0% -> fail
Result: FAILED
```

El proceso termina con código 1. Ahora la versión 2 contra la versión 1, con los mismos casos:

```bash
npm run evals -- priority --ci --version=2 --compare --baseline=1
```

```
Dataset priority (10 cases, at least 10 to conclude): prompt support.classify v2 (database)
  priority (exact): 100.0% [100.0% .. 100.0%] n=10 threshold 80.0% -> pass
Comparison: v2 against v1
  priority: +40.0 pts [10.0% .. 70.0%] n=10 -> better
Result: PASSED
```

| Parte | Significado |
|---|---|
| `[60.0% .. 90.0%]` | Un intervalo de confianza bootstrap (95 %): con 10 casos el puntaje real puede estar en cualquier punto de ese rango. |
| `n=10` | Casos puntuados. Menos de `min_cases` da `insufficient data`, nunca un pass. |
| `threshold 80.0% -> fail` | En `--ci` el proceso falla si el promedio queda por debajo del umbral. |
| `+40.0 pts [10.0% .. 70.0%] -> better` | La diferencia **pareada** por caso y su intervalo. `better` solo cuando todo el intervalo está por encima de 0. |

(Aquí el modelo era un falso con respuestas programadas, así que los números muestran cómo se lee el reporte, no la calidad de un modelo real.)

## 3. Cómo funciona por dentro

**Ciclo de vida de un prompt**

```mermaid
stateDiagram-v2
    [*] --> draft: POST versions
    draft --> draft: PUT version (edit)
    draft --> published: publish
    published --> archived: archive
    note right of published: never edited
    published --> published: activate / A-B / rollback change which one is live
```

1. **Primero los archivos (versión 0).** Los prompts viven como archivos Markdown con un frontmatter (`key`, `description`, `model`, `temperature`, `notes`, `output_schema`): los de Tenshi en `tenshi/ai/prompts/seeds/` y los tuyos en las carpetas de `AI.PROMPTS.SEED_DIRS` (por defecto `src/prompts`). Sin el módulo `prompts` (o sin base de datos: pruebas unitarias, CI, scripts) el registro simplemente lee los archivos como versión 0.
2. **Siembra al arrancar.** Con el módulo activo, cada arranque lee los archivos: una llave nueva se vuelve la versión 1, publicada y activa; el mismo contenido (por hash) no hace nada; un contenido nuevo se vuelve una versión nueva, activa solo si el archivo todavía gestiona ese prompt (su versión activa vino de un seed y no hay A/B); si no, queda como **borrador** para el admin. Nunca sobrescribe una versión publicada. Los seeds no se auditan (git es su historial).
3. **Rutas de admin** (`/prompts`, módulo de roles `AI_PROMPT`, permisos `ai_prompt.create|update|get_by_id|get_all`; `prompts.publish` para publicar, activar, hacer rollback y A/B). Cada cambio es una transacción con la fila bloqueada, queda auditado y limpia la caché en todos los procesos (`AI.PROMPTS.CACHE_SECONDS`, 30).
4. **Usarlo en el código:**

```ts
const prompt = await prompts.get("support.reply").render({ name, company }, { userId });
const answer = await ai.chat(prompt.toRequest(userMessage), prompt.context({ purpose: "support", userId }));
```

`prompt.context(...)` pone `{ key, version }` en la llamada, así que `ai_usage.prompt_key / prompt_version` y `ai_run_steps` registran qué versión respondió. Una ejecución de agente («agent run») elige la versión una vez, la guarda en el punto de control («checkpoint») y la mantiene si la ejecución se pausa y se reanuda, incluso si el admin activó otra mientras tanto (ver [IA y agentes](ai-and-agents.md)).
5. **Plantillas.** `{{x}}` escapa (`& < >` como entidades, sin caracteres invisibles o de control, sin marcadores de rol) porque puede ser texto del usuario; `{{{x}}}` es crudo, para valores que controla tu código. Una variable que falta es un error que la nombra; los valores de más se ignoran. Una plantilla con algo que parece un secreto se rechaza.
6. **A/B.** `PUT /prompts/:key/experiment { version, percent }` o `{ version, flag }` (la segmentación de un feature flag: roles, usuarios, planes). El usuario (o la ejecución) es el sujeto de un hash estable, así que la misma persona siempre ve la misma versión. `DELETE /prompts/:key/experiment` lo termina. Activar o hacer rollback también lo termina. Sin usuario ni ejecución, la llamada decide sola.
7. **Rollback** es un solo paso: la versión anterior pasa a ser la activa y `previous_version` se limpia, así que dos rollbacks seguidos no traen de vuelta la versión mala.
8. **Hash de integridad.** Cada versión tiene `content_hash` (SHA-256 del contenido). Si una fila se editó directamente en la base de datos, su hash ya no coincide: el registro la rechaza (falla cerrado, «fail closed») y escribe el evento de seguridad `ai_prompt.integrity_failed`, en lugar de enviar un prompt envenenado (OWASP LLM05, ver [Guardrails](guardrails.md)).

**Evals** (`tenshi/ai/evals`):

- **Dataset:** un archivo JSON en `AI.EVALS.DIR` (por defecto `evals/`) o en cualquier ruta. El de ejemplo es `evals/ai.task_extractor.json`.
- **Métricas:** `exact` (un campo o la respuesta completa), `contains` (una fracción o todo), `schema` (el **primer** intento, sin reintentos: mide al modelo, no a la red de seguridad), `similarity` (embeddings si hay, si no coseno de palabras), `judge`, `precision_at_k`, `auc`. Cada una da un promedio y un **intervalo bootstrap** con semilla fija (`AI.EVALS.BOOTSTRAP_SAMPLES` 1000, `CONFIDENCE` 0.95, `SEED` 42), así que los mismos datos dan el mismo reporte.
- **Juez LLM:** el prompt `evals.judge` puntúa de 0 a 10 con una rúbrica y debe **citar** la respuesta que juzga; el código comprueba que cada cita esté realmente en la respuesta. Un veredicto con evidencia inventada tiene una oportunidad más; si vuelve a inventar, cuenta como 0 (`verified: false`).
- **Comparar** (`--compare`): empareja los casos de dos versiones, calcula la diferencia media y su intervalo, y dice `better`, `equal`, `worse` o `insufficient_data`. Por defecto la línea base es la versión activa (o la anterior cuando pruebas la activa). Necesita el módulo `prompts` y la base de datos; sin `--version`/`--compare` usa el archivo seed y no usa base de datos.
- **CLI:** `npm run evals -- <dataset> [--ci] [--version=N] [--compare] [--baseline=M] [--out=report.json]`. Con `--ci` el código de salida es 1 si una métrica está por debajo de su umbral, tiene muy pocos casos, o la comparación es `worse`. Los evals usan los perfiles de IA de la configuración: en un pipeline pon `TENSHI__AI__PROVIDER=fake` (sin red, sin costo) para comprobar la instalación, o un proveedor real para medir un modelo real.

**Configuración:** `AI.PROMPTS.SEED_DIRS` (`["src/prompts"]`), `AI.PROMPTS.CACHE_SECONDS` (30), `AI.EVALS.{DIR "evals", MIN_CASES 10, BOOTSTRAP_SAMPLES 1000, CONFIDENCE 0.95, SEED 42}`, `MODULES.prompts`. Ver [CONFIGURATION.md](../CONFIGURATION.md). Si apagas el módulo, sus rutas responden 404 (los datos se quedan) y el código sigue usando los archivos.

## 4. Por qué se hizo así

- **Un registro de prompts con versiones y A/B** ([ADR 0013](../adr/0013-prompt-registry-and-ab-testing.md)). La alternativa eran los prompts como constantes (cada cambio es un release, sin historial, sin medición). El costo: una tabla, una caché con invalidación en el clúster y la disciplina de «las versiones publicadas nunca cambian».
- **A/B por usuario (o ejecución), no por petición al azar.** La misma persona siempre ve la misma redacción: experiencia estable y análisis limpio. Para una ejecución de agentes el sujeto es el id de la ejecución, así que todos sus pasos usan la misma versión.
- **Permiso aparte para publicar.** `prompts.publish` está separado de `ai_prompt.*`: quien escribe borradores no puede cambiar lo que reciben los usuarios.
- **Archivos en git, versiones en la base de datos.** Los desarrolladores cambian un archivo y se usa después del arranque; los admins cambian el comportamiento en vivo sin desplegar. Si un admin publicó el suyo, el archivo queda como borrador en lugar de sobrescribirlo.
- **Datasets como archivos.** Viven junto al código que verifican, funcionan en CI sin base de datos, y el reporte lleva el SHA-256 del archivo, así que sabes qué datos se midieron.
- **Intervalos, no números sueltos.** Con 10 casos, 60 % y 100 % podrían ser suerte. El intervalo y `min_cases` evitan declarar un ganador a partir de ruido.
- **El juez debe citar.** Un juez que puede decir cualquier cosa es en sí mismo una fuente de desinformación (OWASP LLM07).
- **Costo aceptado:** los evals con un modelo real cuestan tokens (corren por `AIClient` y su contabilidad), y los datasets pequeños dan intervalos anchos.

## 5. Qué protege

- **Reproducibilidad:** puedes decir qué versión del prompt produjo una respuesta dada (`ai_usage`, pasos de ejecución).
- **Cambios seguros:** los borradores no afectan a los usuarios; un A/B limita el daño de un mal prompt a un porcentaje; el rollback es una sola llamada.
- **Sin manipulación silenciosa:** las versiones publicadas son inmutables; una fila editada fuera de Tenshi se detecta por su hash y se audita.
- **Sin secretos en los prompts:** una plantilla o archivo que contiene una llave se rechaza, y el escape de `{{x}}` evita que el texto del usuario pase por instrucciones o marcadores de sistema.
- **Quién puede cambiar qué:** escribir, publicar y hacer A/B son permisos separados y todo se audita.
- **Regresiones:** `--ci` hace fallar un pipeline cuando un cambio de prompt empeora las cosas.

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---|---|
| `test/unit/Prompts.test.ts` | `finds the variables, escaped {{x}} and raw {{{x}}}`; `render: a missing variable is an error that names it`; `a row whose content does not match its hash is not intact (OWASP LLM05)`; `describe: A/B: which users get the version B`. |
| `test/unit/PromptsParts.test.ts` | Los lectores de las rutas de admin y los archivos con modelo y temperatura. |
| `test/integration/Prompts.test.ts` | `the seeds are idempotent and never replace a published version`; `a published version is never edited; a draft is...`; `A/B: a percent of the users gets the version B, always the same; a flag; and the rollback in one step`; `OWASP LLM05: a version changed in the database outside Tenshi is refused and audited as a security event`; `a step of a run records the version of its prompt, and a step that goes on keeps it`. |
| `test/e2e/Prompts.e2e.test.ts` | `an admin creates a prompt and its draft, publishes it, and a published version is never edited`; `A/B test, activate, rollback, archive and render`; `the module turned off answers 404...`. |
| `test/unit/Evals.test.ts` | `describe: statistics` (bootstrap con semilla, AUC); `fewer scored cases than min_cases: "insufficient_data", never a pass`; `describe: the judge` (`a verdict with invented quotes gets one more chance...`); `describe: comparison of two versions`; `the CI mode fails when a metric is below its threshold...`. |

## 7. Para entrevistas

**P:** ¿Por qué versionar los prompts en una base de datos en lugar de dejarlos en el código?
**R:** Los prompts cambian más seguido que el código y afectan la calidad. Con versiones puedes publicar sin desplegar, probar uno nuevo con un porcentaje de usuarios, hacer rollback en un paso y saber exactamente qué versión produjo cada respuesta. Tenshi igual mantiene archivos seed en git para los desarrolladores.

**P:** ¿Cómo haces un A/B de un prompt de forma justa?
**R:** Asignas por un hash estable de la llave del prompt y el usuario, de modo que cada persona siempre ve la misma versión, y luego comparas las métricas por versión. En una ejecución de agente, el sujeto es la ejecución, así que todos los pasos usan una sola versión.

**P:** ¿Qué aporta un intervalo de confianza al resultado de un eval?
**R:** Con pocos casos, un puntaje de 60 % contra 100 % podría ser suerte. Tenshi reporta un intervalo bootstrap, exige un mínimo de casos y llama «better» a la versión B solo cuando el intervalo de la diferencia pareada queda completamente por encima de cero.

**P:** ¿Cómo proteges contra un prompt manipulado?
**R:** Las versiones publicadas son inmutables por la API, cada una tiene un `content_hash` SHA-256, y el registro rechaza (y audita como evento de seguridad) una fila cuyo contenido no coincide, así que una edición directa en la base de datos no puede cambiar en silencio el comportamiento del modelo.

**P:** ¿Por qué el juez LLM debe citar la respuesta?
**R:** Un juez puede alucinar evidencia. El código verifica que cada cita esté en la respuesta; la evidencia inventada se reintenta una vez y después se cuenta como puntaje 0.

## 8. Pruébalo tú

Corre el dataset de ejemplo con el proveedor fake (sin red, sin costo, sin base de datos):

```bash
# Linux / macOS
TENSHI__AI__PROVIDER=fake npm run evals -- ai.task_extractor
# PowerShell
$env:TENSHI__AI__PROVIDER='fake'; npm run evals -- ai.task_extractor
```

Observa, con la salida real de esa corrida:

```
Dataset ai.task_extractor (10 cases, at least 10 to conclude): prompt ai.task_extractor v0 (file)
  valid_json (schema): 100.0% [100.0% .. 100.0%] n=10 threshold 100.0% -> pass
  priority (exact): 20.0% [0.0% .. 50.0%] n=10 -> reported
  due_date (exact): 40.0% [10.0% .. 70.0%] n=10 -> reported
  title_words (contains): 0.0% [0.0% .. 0.0%] n=10 -> reported
Result: PASSED
```

El modelo fake responde el objeto más simple que cabe en el esquema: siempre es JSON válido (100 %) pero no entiende nada (priority 20 %). Esa es justo la diferencia que miden las métricas. Ahora agrega `--ci`: sigue pasando, porque solo `valid_json` tiene umbral. Agrega `"threshold": 0.8` a `priority` en `evals/ai.task_extractor.json` y corre otra vez: el código de salida pasa a 1 (deshaz el cambio después con `git checkout evals/ai.task_extractor.json`). Después lee la prueba `the CI mode fails when a metric is below its threshold, and passes when every one is above` en `test/unit/Evals.test.ts`.

---
**Anterior:** [MCP: servidor y cliente](mcp.md) · **Siguiente:** [Reportes y tableros](reports.md) · **Índice:** [Índice de la documentación](../README.md)
