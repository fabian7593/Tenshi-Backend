# 0001. `tenshi/` es el framework y `src/` es solo la aplicación

> English: [docs/en/adr/0001-framework-and-app-split.md](../../en/adr/0001-framework-and-app-split.md)

**Estado:** aceptada

## Contexto

En Tenshi 1.x el código del framework y el código de la aplicación vivían juntos dentro de `src/`. Un proyecto que quería tomar una versión nueva de Tenshi tenía que mezclar los cambios a mano, y nunca estaba claro qué archivos eran «nuestros» y cuáles eran «del framework». Las funciones incluidas (usuarios, roles, facturación, IA...) estaban al lado de los módulos propios del proyecto.

## Decisión

- `tenshi/` es **todo el framework**: las carpetas del núcleo, los módulos que vienen incluidos (`tenshi/builtin/`), sus entidades, migraciones, CLIs, seeds, plantillas, mensajes y el punto de entrada (`tenshi/index.ts`, `tenshi/app/App.ts`).
- `src/` es **solo la aplicación**: `server.ts`, `appModules.ts` (la composición) y las carpetas `modules`, `entity`, `migrations`, `prompts`, `seeds`. Un proyecto limpio tiene estas carpetas casi vacías.
- El framework **nunca importa desde `src/`**. Encuentra la composición por una convención de ruta: `tenshi/app/Composition.ts` carga `src/appModules`. Los alias `@modules/*`, `@entity/*`, `@index/*`, `@data/*` apuntan dentro de `src/` y no se permiten en `tenshi/`.
- Los mensajes de la aplicación (`src/data/json/messages.json`) se suman a los del framework y los **sobrescriben**.
- Un módulo incluido no se edita: si un proyecto necesita otro comportamiento, copia el módulo a `src/modules` (o lo extiende desde ahí).

## Alternativas consideradas

- **Publicar el framework como paquete de npm.** Es más limpio para actualizar, pero un proyecto no podría leer ni recorrer el código con facilidad, y eso perjudica el objetivo de aprendizaje del repositorio. La separación por carpetas deja abierta la puerta a publicarlo más adelante.
- **Un monorepo con workspaces.** Más herramientas (enlace entre workspaces, orden de compilación) de las que justifica un solo framework con una sola aplicación.
- **Dejar todo en `src/` y confiar en la disciplina.** Eso hacía la versión 1.x, y el límite se fue erosionando.

## Consecuencias

- Actualizar es, en su mayor parte, reemplazar `tenshi/`; la aplicación conserva sus propias carpetas.
- Quien editó un módulo incluido en 1.x debe mover esos cambios a un módulo propio (mira [Actualización](../UPGRADING.md)).
- La regla se hace cumplir, no solo se escribe: una prueba de arquitectura falla si `tenshi/` importa código de la aplicación, y ESLint (`no-restricted-imports`) lo repite. Los alias de `tsconfig.json`, `jest.config.js` y `tenshi/aliases.ts` deben seguir iguales (también se prueba).
- La convención (`src/appModules`) no es un import estático, y por eso la prueba de arquitectura la permite.

## Guías y pruebas relacionadas

- [Arquitectura](../ARCHITECTURE.md), [Módulos y el generador](../core/modules-and-generator.md), [Convenciones](../CONVENTIONS.md)
- `test/unit/Architecture.test.ts`, `test/unit/AppMessages.test.ts`
