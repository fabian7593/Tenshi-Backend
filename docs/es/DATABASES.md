# Elegir la base de datos

> English: [docs/en/DATABASES.md](../en/DATABASES.md) · Índice: [Índice de la documentación](README.md)

Tenshi guarda sus datos en uno de cuatro motores: **MariaDB, MySQL, PostgreSQL o SQL Server**. La clave `DB.TYPE` dice cuál. Tu código no cambia: escribes cada migración y cada consulta una sola vez, y corre en todos.

## Contenido
- [¿Cuál elijo?](#cuál-elijo)
- [Los cuatro, lado a lado](#los-cuatro-lado-a-lado)
- [Un ejemplo por motor](#un-ejemplo-por-motor)
- [Qué cambia en cada motor](#qué-cambia-en-cada-motor)
- [Escribes el SQL una sola vez](#escribes-el-sql-una-sola-vez)
- [Cuando no arranca](#cuando-no-arranca)

## ¿Cuál elijo?

**Si no tienes una razón para elegir otro, usa MariaDB.** Es gratis, Tenshi se escribe y se prueba primero ahí, y trae todo adentro: no hay nada más que instalar.

| Tu caso | Elige | Por qué |
|---|---|---|
| Empiezas de cero | MariaDB | Es el recomendado. El instalador lo ofrece primero |
| Tu hosting solo te da MySQL 8 | MySQL | Habla el mismo idioma que MariaDB. No tiene vectores |
| Tu equipo conoce PostgreSQL, o tu nube ya tiene uno con sus respaldos | PostgreSQL | Un servidor menos que aprender y cuidar |
| Le vendes a una empresa que ya paga SQL Server | SQL Server | Su gente conserva sus respaldos, sus permisos y sus herramientas |

**Elige al inicio.** El mismo proyecto puede correr mañana en otro motor, pero Tenshi no pasa tus datos de uno a otro: ese es un trabajo aparte.

**Ejemplo.** Una clínica con su propio departamento de informática te pide instalar tu SaaS en su servidor, y su regla es «todo en SQL Server». Sigues desarrollando en MariaDB, y esa instalación lleva `DB.TYPE: "mssql"` en su archivo de configuración.

## Los cuatro, lado a lado

| | MariaDB | MySQL | PostgreSQL | SQL Server |
|---|---|---|---|---|
| `DB.TYPE` | `mariadb` | `mysql` | `postgres` | `mssql` |
| Versión más vieja que sirve | 11.7 | 8.0 | 14 | 2022 |
| Puerto usual | 3306 | 3306 | 5432 | 1433 |
| Precio del motor | Gratis | Gratis (Community) | Gratis | De pago en producción. Developer es gratis para desarrollar y probar; Express es gratis con un límite de tamaño |
| Qué necesita su usuario para que `npm run setup` cree la base | `CREATE` | `CREATE` | `CREATEDB` | El rol `dbcreator` |
| Vectores (el módulo `vector`) | Sí | No | Con la extensión pgvector | No |
| La búsqueda por palabras en tus documentos (el módulo `rag`) | Su índice FULLTEXT | Su índice FULLTEXT | Su propia búsqueda de texto | Cuenta cuántas de las palabras tiene cada trozo |

Cada cambio de Tenshi corre todas sus pruebas en MariaDB 11.8, y un grupo más corto (`npm run test:engines`) en PostgreSQL 17 y SQL Server 2022. MySQL no tiene una corrida propia: usa el mismo SQL que MariaDB, así que corre `npm run test:engines` en el tuyo antes de publicar.

## Un ejemplo por motor

Cada ejemplo inicia un servidor con Docker para tu computadora, crea un usuario para Tenshi y corre el instalador. La contraseña va en un archivo, así nunca queda en el historial de tu shell, y ese archivo nunca se sube al repositorio. El instalador pide la contraseña sin mostrarla.

### MariaDB

Los pasos completos, también sin Docker, están en [Primeros pasos](GETTING-STARTED.md#2-instala-mariadb-si-no-la-tienes).

```bash
npm run tenshi init -- --db-type=mariadb --db-user=tenshi
```

### PostgreSQL

```bash
# postgres.env  (nunca lo subas al repositorio)
POSTGRES_PASSWORD=<choose-a-password>
```

```bash
docker run -d --name tenshi-postgres -p 5432:5432 --env-file postgres.env pgvector/pgvector:pg17
```

Esa imagen es PostgreSQL 17 con pgvector adentro. Abre el cliente (`psql -U postgres`) y crea el usuario:

```sql
CREATE ROLE tenshi LOGIN CREATEDB PASSWORD '<choose-a-password>';
```

```bash
npm run tenshi init -- --db-type=postgres --db-user=tenshi
```

### SQL Server

El contenedor te pide aceptar la licencia de Microsoft (`ACCEPT_EULA=Y`): léela primero. La contraseña necesita 8 caracteres o más, con mayúsculas, minúsculas y números.

```bash
# mssql.env  (nunca lo subas al repositorio)
ACCEPT_EULA=Y
MSSQL_SA_PASSWORD=<choose-a-password>
```

```bash
docker run -d --name tenshi-mssql -p 1433:1433 --env-file mssql.env mcr.microsoft.com/mssql/server:2022-latest
```

Abre cualquier cliente como `sa` y crea el usuario:

```sql
CREATE LOGIN tenshi WITH PASSWORD = '<choose-a-password>';
ALTER SERVER ROLE dbcreator ADD MEMBER tenshi;
```

```bash
npm run tenshi init -- --db-type=mssql --db-user=tenshi
```

`--db-type` trae el puerto usual del motor. Escribe `--db-port` solo cuando el tuyo es otro.

## Qué cambia en cada motor

`npm run setup` prepara todo esto en una base que crea él mismo. Si un administrador te crea la base, esto es lo que hay que pedirle; `npm run doctor` dice qué falta.

**PostgreSQL**
- **La extensión `citext`.** Hace que `Ana@example.com` y `ana@example.com` sean el mismo correo, como en los otros motores. La puede crear el dueño de la base.
- **El usuario debe ser el dueño de la base.** Desde PostgreSQL 15, solo el dueño crea tablas.
- **La extensión `vector` (pgvector)**, solo si prendes el módulo `vector`. PostgreSQL solo deja que la cree un administrador del servidor. Si tu usuario no lo es, `npm run setup` se detiene y te lo dice: el administrador ejecuta `CREATE EXTENSION IF NOT EXISTS vector;` una vez en tu base, y tú repites el setup.

**SQL Server**
- **Una collation que termine en `CI_AS`** (no distingue mayúsculas). Es la usual. Si tu servidor tiene otra, el setup le pone una correcta a la base que crea.
- **`READ_COMMITTED_SNAPSHOT` prendido**, para que quien lee no espere a quien escribe.
- **Los inicios de sesión de SQL Server** (el «modo mixto» de su configuración): Tenshi entra con un usuario y una contraseña.

## Escribes el SQL una sola vez

Tenshi y tu proyecto hablan **un solo SQL, el de MySQL**. Entre tu código y el servidor hay un traductor que escribe cada instrucción para el motor de `DB.TYPE`. En MariaDB y MySQL no se traduce nada.

```ts
// Una migración, la misma para los cuatro motores
await queryRunner.query("CREATE TABLE `visits` (`id` int NOT NULL AUTO_INCREMENT, `pet_id` int NOT NULL, `note` varchar(200) NULL, " +
    "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (`id`), KEY `IDX_visits_pet` (`pet_id`)) ENGINE=InnoDB");

// Una consulta, la misma para los cuatro motores
const last = await manager.query("SELECT `id`, `note` FROM `visits` WHERE `pet_id` = ? ORDER BY `id` DESC LIMIT 5", [petId]);
```

| Tú escribes | En PostgreSQL queda | En SQL Server queda |
|---|---|---|
| `?` para un valor | `$1` | `@0` |
| `int ... AUTO_INCREMENT` | `integer ... AS IDENTITY` | `int IDENTITY` |
| `varchar(200)`, que ignora mayúsculas | `citext`, con su límite de 200 | `nvarchar(200)` |
| `datetime` | `timestamptz(3)` | `datetime2(3)` |
| `ON DUPLICATE KEY UPDATE` | `ON CONFLICT ... DO UPDATE` | `MERGE` |
| `LIMIT 5` | igual | `TOP` u `OFFSET ... FETCH` |
| `GET_LOCK` (un proceso a la vez) | un candado de aviso (advisory lock) | `sp_getapplock` |

La respuesta también es la de MySQL: `insertId`, `affectedRows`, las fechas como `Date` y los códigos de los errores (`ER_DUP_ENTRY`, `ER_LOCK_DEADLOCK`). Un `datetime` guarda ahí sus milisegundos, porque esos dos motores redondean al segundo siguiente y una fecha de «ahora» quedaría en el futuro.

Cinco reglas para que tu SQL sirva en todos:

1. **Los valores siempre viajan aparte**, con `?`. También es lo que detiene una inyección de SQL.
2. **Escribe el SQL de MySQL**, también cuando tu servidor es PostgreSQL. Lo que solo tiene un motor amarra tu proyecto a él.
3. **Prefiere el repositorio y el generador.** `npm run tenshi generate` escribe por ti la tabla, su migración y sus consultas, y `npm run migration:generate` compara tus entidades con la base en los cuatro motores y escribe el mismo SQL común.
4. **`assertMySqlFamily` en una migración generada no es un límite.** Es un nombre viejo: revisa que el motor sea uno de los cuatro.
5. **Pruébalo en tu motor.** `npm run test:engines` corre el grupo corto de pruebas en la base de tus ajustes de prueba ([Pruebas](TESTING.md#las-pruebas-en-otro-motor)).

Si una instrucción no tiene equivalente, el error dice qué parte y en qué motor, antes de ejecutar nada. El SQL escrito para un solo motor (con sus propios `"nombres"`, `[nombres]` o `$1`) va tal como lo escribiste.

**El respaldo de `npm run module:purge`** lleva las tablas y las filas en MariaDB y MySQL. En PostgreSQL y SQL Server lleva las filas: para restaurarlo, prende el módulo, corre `npm run migration:run` y después el archivo.

Por qué se hizo así: [ADR 0034](adr/0034-one-sql-dialect-translated.md).

## Cuando no arranca

| Mensaje | Causa usual | Qué hacer |
|---|---|---|
| `Cannot reach the database server` | No está corriendo, o el host o el puerto están mal | Inícialo. Revisa `DB.HOST` y `DB.PORT` |
| `The database "..." does not exist` | Nunca se creó | `npm run setup` |
| `Access denied for the user` | El usuario o la contraseña | Revisa `DB.USER` y `TENSHI_DB_PASSWORD`. En SQL Server, también que acepte inicios de sesión de SQL Server |
| `The user "..." has no rights in the database` | PostgreSQL 15 o más nuevo, y el usuario no es el dueño | Ejecuta el `ALTER DATABASE ... OWNER TO` del mensaje |
| `the server is too old` | Una versión más vieja que la de la tabla | Actualiza el servidor |

---
**Anterior:** [Primeros pasos](GETTING-STARTED.md) · **Siguiente:** [Configuración](CONFIGURATION.md) · **Índice:** [Índice de la documentación](README.md)
