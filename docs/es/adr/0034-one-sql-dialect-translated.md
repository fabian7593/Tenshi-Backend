# 0034. Un solo dialecto de SQL, traducido en la conexión

> English: [0034-one-sql-dialect-translated.md](../../en/adr/0034-one-sql-dialect-translated.md)

**Estado:** aceptada

## Contexto

`DB.TYPE` aceptaba `postgres` y `mssql` desde la primera versión, pero solo funcionaban MariaDB y MySQL: unas 120 migraciones y cientos de consultas estaban escritas en el SQL de MySQL, igual que el código de cada proyecto hecho con Tenshi. La gente pedía PostgreSQL (lo que corre en su nube) y SQL Server (lo que sus clientes ya pagan).

## Decisión

- **Tenshi y sus proyectos conservan un solo SQL, el de MySQL.** Un traductor (`tenshi/persistance/Dialect/`) se sienta en la conexión y escribe cada instrucción para el motor de `DB.TYPE`: los valores, los nombres, las fechas, `ON DUPLICATE KEY UPDATE`, `INSERT IGNORE`, `LIMIT`, JSON, los candados, `CREATE TABLE` y `ALTER TABLE`, y el número de filas y el id nuevo de la respuesta.
- **En MariaDB y MySQL no se traduce nada**: la instrucción sale como se escribió, así que el motor recomendado no paga nada por esto.
- **Las migraciones son los mismos archivos en todos los motores.** Una base nueva, sea cual sea su motor, las corre todas en orden.
- **Lo que los motores hacen distinto se prepara una vez, al crear la base** (`npm run setup`): la extensión `citext` en PostgreSQL, una collation que no distingue mayúsculas y `READ_COMMITTED_SNAPSHOT` en SQL Server. `npm run doctor` lo revisa.
- **Una versión mínima por motor** (PostgreSQL 14, SQL Server 2022), y el setup se detiene en una más vieja.
- **MariaDB sigue siendo el de por defecto.** Ahí corre toda la suite; en los otros dos corre el grupo corto de `npm run test:engines`, en su propio job del CI.

## Alternativas consideradas

- **Reescribir cada consulta con el query builder del ORM.** Toca cientos de consultas que funcionan y están probadas, y el SQL de cada proyecto seguiría siendo problema suyo.
- **Un juego de migraciones por motor.** Tres archivos que escribir y probar en cada cambio, y el día que se olvida uno solo se rompe ese motor.
- **Crear las tablas desde las entidades en los otros motores.** Rápido para una base nueva, pero la siguiente versión no tendría cómo cambiarla.

## Consecuencias

- Una persona aprende un solo SQL. Una migración del generador corre en los cuatro motores.
- Una instrucción que solo entiende un motor no se puede llevar a otro, y el traductor no ayuda: las reglas están en [Elegir la base de datos](../DATABASES.md#escribes-el-sql-una-sola-vez).
- El traductor es código del framework: cada forma nueva de SQL que Tenshi use necesita su caso y su prueba unitaria. Una prueba lee cada instrucción de `tenshi/` y `src/`, así una sin traducción falla ahí y no en la instalación de un cliente.
- Pasar los datos de un proyecto en marcha de un motor a otro no es parte de esto.

## Guías y pruebas relacionadas

- [Elegir la base de datos](../DATABASES.md), [Configuración](../CONFIGURATION.md), [Pruebas](../TESTING.md)
- `test/unit/SqlDialect.test.ts` (el traductor), `test/unit/SqlEveryEngine.test.ts` (cada instrucción del código tiene traducción), `test/integration/EngineValues.test.ts` (los mismos valores en cada motor), `test/unit/DatabaseEngines.test.ts`, `scripts/test-engines.js`
