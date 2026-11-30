# 0017. El contrato de la API se genera a partir del código

> English: [docs/en/adr/0017-contract-generated-from-code.md](../../en/adr/0017-contract-generated-from-code.md)

**Estado:** aceptada

## Contexto

Un backend necesita una descripción de su API (OpenAPI), una colección de Postman y un cliente para quienes desarrollan el front end. Si se escriben a mano, los tres quedan desactualizados. Tenshi ya tiene rutas que declaran, en un `RequestHandlerBuilder`, su módulo de roles, permiso, campos obligatorios, DTO, créditos y transacción.

## Decisión

- El documento OpenAPI 3.1 se **construye a partir del código**, sin nada escrito a mano (`tenshi/openapi/`):
  - Una **sonda** (`RouteProbe`) ejecuta el último manejador de cada ruta con una petición falsa hasta que `RequestHandlerBuilder.build()` lanza una parada especial con el `RequestHandler` que construyó la ruta. Nada de lo que viene después de `build()` se ejecuta (ni controlador, ni servicio, ni base de datos).
  - Un **recolector** lee el permiso, la forma del cuerpo y la forma de la respuesta (a partir del DTO y de las columnas de TypeORM). Un permiso solo se publica si es exacto: adivinar sería peor que no decir nada.
  - **Regla para las rutas:** construye el `RequestHandlerBuilder` **primero**. Las rutas de protocolo que no usan el builder (tus, `/openapi.json`) se marcan con `noProbe()`; los datos extra se añaden con `describe()`.
- **Defensa en profundidad:** mientras se sondea, se bloquean el acceso a la base de datos, las transacciones, las llamadas a proveedores, el HTTP saliente y el correo (`assertNotProbing`). La sonda vence a 1 segundo.
- **Producción nunca sondea.** `/openapi.json` sirve el archivo hecho por `npm run openapi`, filtrado a los módulos que están montados y activos; con `OPENAPI.PRODUCTION = "off"` (por defecto) responde 404, o `"protected"` (JWT, API key y el permiso `openapi.read`). Swagger UI es solo para desarrollo.
- La **colección de Postman** y el **cliente TypeScript** se generan desde el documento OpenAPI (`npm run postman`, `npm run client`; `npm run contract` hace los tres). Los escenarios especiales de Postman viven en `automation/postman-scenarios.json`; los archivos generados no se editan a mano.
- Una prueba falla cuando se añade o cambia una ruta y los archivos generados quedan desactualizados. `npm run contract -- --check` hace la misma comprobación.

## Alternativas consideradas

- **OpenAPI escrito a mano o decoradores en cada ruta.** Exige reescribir todas las rutas y se desalinea.
- **Análisis estático del código fuente.** No puede ver los valores que el builder tiene en tiempo de ejecución.
- **Generar en tiempo de ejecución en producción.** Es más lento y ejecuta código de rutas en un servidor de producción.

## Consecuencias

- Una ruta que hace trabajo real antes de `build()` lo ejecutaría con una petición falsa (se mitiga con `noProbe()`, el timeout y una prueba que encuentra las rutas que no se pueden sondear).
- Las rutas que leen su cuerpo dentro del controlador muestran un objeto libre hasta que añades `describe()`.
- Los archivos generados son grandes y están versionados (`openapi.json`, el cliente, la colección).

## Guías y pruebas relacionadas

- [OpenAPI, Postman y el cliente TypeScript](../modules/openapi-and-generator.md), [Capas y una petición](../core/request-lifecycle.md), [ADR 0019](0019-generator-first.md)
- `test/unit/OpenApiProbe.test.ts`, `test/unit/OpenApiBuilder.test.ts`, `test/unit/ContractGenerators.test.ts`, `test/e2e/OpenApi.e2e.test.ts`
