# 0011. Ejecuciones de agente que se reanudan por re-ejecución con puntos de control

> English: [docs/en/adr/0011-resumable-agent-runs.md](../../en/adr/0011-resumable-agent-runs.md)

**Estado:** aceptada

## Contexto

Una ejecución de agente («agent run») puede durar minutos u horas: varias llamadas al modelo, herramientas, una persona que aprueba un paso, una pausa cuando los créditos se acaban. El proceso puede reiniciarse o el «worker» puede morir. La ejecución debe continuar, no empezar de nuevo, y no debe cobrar dos veces los pasos ya hechos.

## Decisión

- Una ejecución es un **trabajo («job») de la cola** (`ai_runs` más `ai_run_steps`). Cada paso terminado es un **punto de control («checkpoint»)** (su resultado y sus créditos).
- Reanudar **vuelve a ejecutar el código de orquestación**, y cada paso que ya tiene un checkpoint devuelve su resultado guardado en lugar de correr otra vez («ejecución durable»). La orquestación sigue siendo TypeScript normal y legible. El precio: debe ser **determinista** dados los resultados de sus pasos (nada de `Date.now()` ni `Math.random()` que cambien el camino); si no, la ejecución falla con `RunReplayError`.
- **Fencing (cercado):** cada ejecución tiene un `lease_token` además del «lease» (reserva con tiempo límite) del trabajo. El lease del trabajo dice quién trabaja; el token impide que un «worker» lento que perdió el trabajo escriba un checkpoint o un final. Un índice único sobre (ejecución, paso) es la segunda barrera.
- Una ejecución se **pausa** (no falla) cuando hace falta una aprobación, cuando se alcanza el límite del ciclo de herramientas, cuando una revisión no aprueba, o cuando los créditos llegan al porcentaje de pausa del plan (`ai_credits_pause_at_percent`) o se acaban. El usuario puede comprar créditos y continuar, o cerrar la ejecución (termina como `completed` con `is_partial` y un `close_reason`).
- El porcentaje de pausa cuenta en su base los créditos del plan **y los paquetes**, porque un paquete se compra justamente para seguir trabajando.
- La cola solo reintenta los errores de IA que se pueden reintentar; cualquier otro error hace fallar la ejecución de inmediato.
- La duración de una ejecución es la suma de sus pasos, así que las horas de espera por una aprobación no cuentan.

## Alternativas consideradas

- **Persistir la pila de llamadas o usar un motor de flujos de trabajo (Temporal y similares).** Es potente, pero es una dependencia externa grande.
- **Una máquina de estados escrita a mano para cada agente.** Es verbosa; cada agente nuevo repite la misma tubería.
- **Reiniciar desde el principio.** Cobra dos veces y repite los efectos secundarios.

## Consecuencias

- Quienes escriben agentes deben mantener las orquestaciones deterministas.
- Si un «worker» muere *durante* una llamada al modelo, esa llamada se repite al reanudar (se cobra otra vez ese paso); las herramientas con resultado guardado no se repiten, y una herramienta que se ejecutó pero no se guardó se repite con la misma idempotency key.
- Cancelar una ejecución en curso espera hasta su siguiente checkpoint.

## Guías y pruebas relacionadas

- [IA y agentes](../modules/ai-and-agents.md), [Créditos de IA](../modules/credits.md), [Cola y trabajos](../modules/queue-and-jobs.md), [ADR 0007](0007-402-insufficient-credits.md)
- `test/integration/AgentRuns.test.ts`, `test/e2e/AgentRuns.e2e.test.ts`, `test/e2e/AgentRunsMulti.e2e.test.ts`
