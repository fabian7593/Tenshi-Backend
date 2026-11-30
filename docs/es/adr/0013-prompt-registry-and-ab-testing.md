# 0013. Un registro de prompts con versiones y pruebas A/B

> English: [docs/en/adr/0013-prompt-registry-and-ab-testing.md](../../en/adr/0013-prompt-registry-and-ab-testing.md)

**Estado:** aceptada

## Contexto

Los prompts de sistema eran cadenas de texto en la configuración o en el código. Cambiar uno exigía un despliegue, no había historial ni forma de volver atrás ni de comparar dos versiones, y un prompt editado directamente en la base de datos podía envenenar el modelo (OWASP LLM04, envenenamiento de datos y del modelo).

## Decisión

- Los prompts viven en un **registro** (`prompts.get("support.reply")`): **archivos** (`*.md` en `AI.PROMPTS.SEED_DIRS`, por defecto `src/prompts`, más los seeds del framework) y, con el módulo `prompts` activo, **versiones en la base de datos**.
- Una versión publicada **nunca cambia**. Publicar crea una versión nueva; el **rollback** vuelve a la anterior (un solo paso: después se limpia `previous_version_id`, así que dos rollbacks no devuelven la versión mala).
- **Los seeds solo se activan mientras el archivo administra el prompt.** Un desarrollador cambia el archivo y se usa en el siguiente arranque; si un administrador publicó su propia versión, el archivo queda como borrador. Los seeds no se auditan (git es su historial).
- **Integridad por hash:** una fila editada a mano se rechaza (falla cerrado) y se audita una vez por versión y por proceso.
- **A/B por sujeto, no por petición al azar:** el mismo usuario siempre ve la misma versión (experiencia estable, análisis limpio), con un hash que coincide con la segmentación de los «feature flags». Una ejecución de agente usa su id como sujeto, así que todos sus pasos usan una sola versión, fijada en el punto de control («checkpoint»). El porcentaje vive en la base de datos y cambia en vivo.
- `{{x}}` **escapa** su valor, `{{{x}}}` no: por defecto todo valor se trata como entrada del usuario.
- Existe un permiso aparte, **`prompts.publish`**: quien escribe borradores no cambia lo que reciben los usuarios.
- Los evals (`npm run evals`) ejecutan datasets guardados en archivos, que se pueden usar en CI sin base de datos.

## Alternativas consideradas

- **Prompts en la configuración.** Sin versiones, sin A/B, y solo con recarga al estilo de los secretos.
- **Elección aleatoria por petición.** Resultados ruidosos y una experiencia confusa para el usuario.
- **Un servicio de terceros para administrar prompts.** Otra dependencia y datos que salen del sistema.

## Consecuencias

- Una búsqueda extra y una comprobación de hash por cada uso de un prompt (en caché por versión).
- Sin usuario ni sujeto, el A/B decide al azar para esa llamada.
- `AI.PROMPTS.SEED_DIRS` se lee una sola vez por proceso.

## Guías y pruebas relacionadas

- [Prompts y evals](../modules/prompts-and-evals.md), [Guardrails](../modules/guardrails.md), [IA y agentes](../modules/ai-and-agents.md)
- `test/unit/Prompts.test.ts`, `test/integration/Prompts.test.ts`, `test/e2e/Prompts.e2e.test.ts`
