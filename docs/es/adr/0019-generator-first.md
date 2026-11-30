# 0019. Primero el generador: los módulos nuevos se generan y luego se adaptan

> English: [docs/en/adr/0019-generator-first.md](../../en/adr/0019-generator-first.md)

**Estado:** aceptada

## Contexto

Todo módulo de Tenshi necesita los mismos doce archivos o así (entidad, migración, DTO, validaciones, repositorio, servicio, controlador, rutas, `defineModule`, tres archivos de pruebas) escritos con el mismo estilo, con permisos, acciones auditadas y migraciones idempotentes. Escribirlos a mano es lento y cada persona (o asistente de IA) comete errores distintos. El estándar del proyecto lo hacen cumplir las pruebas, así que desviarse del estilo sale caro.

## Decisión

- Un módulo nuevo o un CRUD **se genera** con `npm run tenshi generate ...` y **después se adapta**. La regla está escrita en `AGENTS.md`, `CLAUDE.md` y las skills del proyecto.
- El generador (en `automation/`, no en el runtime) admite:
  - `generate module <Name> [--tenant] [--folder=] [--fields=]`: una tabla y sus archivos;
  - `generate -- --spec <file>`: varias tablas, relaciones 1-N y N-N (con valores seguros por defecto: `RESTRICT` cuando es obligatoria, `SET NULL` cuando no, `CASCADE` para las filas de unión), índices, endpoints extra, permisos y acciones auditadas, validado contra un esquema JSON;
  - `generate entity` y `generate endpoint` para módulos que él mismo hizo (guarda `module.spec.json` y edita en anclas como `// tenshi:endpoints`);
  - `--dry-run`, `--no-tests`, `--no-contract`.
- **Nunca sobrescribe** un archivo (los archivos existentes se informan como `kept`) y ejecuta `npm run contract` y las pruebas que escribió.
- El código generado sigue el estándar: bloque de encabezado, clases `RuleError` con una tabla de reglas, `ActionController` para que los endpoints extra se añadan como métodos, y eventos `<name>.created/updated/deleted` como acciones auditadas.
- Un endpoint extra se genera con un **`TODO` que lanza «not written yet»** (un 500 visible con una referencia de log), así que una regla a medio escribir no puede pasar desapercibida.
- Los secretos nunca se aceptan como argumentos (`npm run tenshi init` tampoco los acepta).

## Alternativas consideradas

- **Copiar y editar un módulo existente.** Arrastra los restos del otro módulo.
- **Un framework CRUD en tiempo de ejecución, sin código generado.** Esconde una lógica que los equipos necesitan leer, cambiar y probar; además no genera pruebas ni migraciones.
- **Scaffolding con una herramienta de terceros.** No conocería las convenciones de Tenshi.

## Consecuencias

- El generador es en sí mismo código que mantener; sus plantillas deben seguir cada cambio del estándar (las pruebas compilan lo que genera).
- El código generado es un punto de partida: las reglas de negocio de los métodos con `TODO` se escriben a mano.
- `generate entity` y `endpoint` solo funcionan en módulos que tienen un spec; los módulos hechos a mano se editan a mano.

## Guías y pruebas relacionadas

- [Módulos y el generador](../core/modules-and-generator.md), [Primeros pasos](../GETTING-STARTED.md), [Trabajar con Claude](../WORKING-WITH-CLAUDE.md), [Convenciones](../CONVENTIONS.md)
- `test/unit/ModuleGenerator.test.ts`, `test/unit/Spec.test.ts`, `test/e2e/ModuleGenerator.e2e.test.ts`, `test/e2e/SpecGenerator.e2e.test.ts`, `test/unit/Conventions.test.ts`
