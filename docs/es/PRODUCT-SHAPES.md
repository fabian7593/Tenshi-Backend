# Elige la forma de tu producto

> English: [original](../en/PRODUCT-SHAPES.md)
> **Nivel:** principiante  ·  **Tiempo de lectura:** 15 min

Tenshi es una **plantilla**: el mismo código es un SaaS normal donde cada cuenta es una persona, o un SaaS donde las personas trabajan juntas dentro de **empresas** (en el código y en la API se llaman *organizations*). La forma se elige al crear el proyecto y se puede cambiar después. Esta guía explica cada forma, cómo elegir, cómo cambiarla y qué muestra la web (Tenshi Frontend) en cada una. Todas las claves y comandos de abajo existen en el código.

¿Quieres ver cada forma con un producto real, quién paga y cómo se cobra? [Modelos de SaaS](SAAS-MODELS.md). Sin palabras técnicas: [Qué puedes construir con Tenshi](WHAT-YOU-CAN-BUILD.md).

## ¿Cuál elijo?

Empieza aquí. Una pregunta lo decide: **¿quién usa tu producto y quién paga?**

**El caso más común, y el que viene por defecto: un SaaS personal.** Sin empresas ni equipos. Cada cuenta es una persona que lo usa y lo paga sola (una app de notas, un registro de hábitos, un asistente de escritura con IA). Es la forma `personal` con tenencia `single`. Es el camino más simple: no eliges nada especial y nunca necesitas `tenancy:to-multi`, a menos que algún día quieras equipos.

| Tu caso | Elige |
|---|---|
| Cada cliente es una persona que paga sola (app de notas, registro de hábitos, asistente de escritura con IA) | **`personal`** (`single`). Es el defecto. No hay nada que migrar. |
| Una app interna para el equipo de una empresa | `single`. Si después necesita empresas: `tenancy:to-multi --strategy=shared`. |
| Cada cliente es una empresa que invita a su equipo | `team` (`multi`) desde el inicio. |
| Tengo un SaaS personal y ahora mis clientes quieren equipos | `tenancy:to-multi --strategy=per-user`. |
| Mi app interna ahora necesita empresas | `tenancy:to-multi --strategy=shared`. |

No confundas las dos palabras:

- `personal` es una persona, **sin ninguna empresa**.
- `per-user` es una forma de pasar a `multi`: **cada cliente recibe una empresa** a la que puede invitar gente.

### Ejemplo: un SaaS personal que quiere equipos (`per-user`)

- **Antes.** Un registro de hábitos con tres clientes. Cada uno tiene su plan, sus créditos y sus hábitos. No hay empresas.
- **Corres.** `npm run tenancy:to-multi -- --strategy=per-user`, luego pones `TENANCY.MODE` en `"multi"` y reinicias.
- **Después.** Tres empresas, una por cliente, cada una con el nombre de su cliente. Cada cliente es el **dueño** de su empresa y puede invitar gente. El plan, los créditos y los datos de cada cliente pasan a la empresa de ese cliente. Tú, el super admin, no recibes empresa: operas la plataforma. Lo que no tiene un dueño claro no se toca y sale en pantalla para que decidas.

### Ejemplo: una app interna que necesita empresas (`shared`)

- **Antes.** Una herramienta que usan las 12 personas de una empresa. El jefe es el super admin.
- **Corres.** `npm run tenancy:to-multi -- --strategy=shared --owner=jefe@empresa.test --name="La empresa"`, luego pones `TENANCY.MODE` en `"multi"` y reinicias.
- **Después.** Una empresa, «La empresa», con las 12 personas como miembros (con los mismos roles de antes) y el jefe como dueño. Todos los datos y el plan son de ella. Desde ahora se pueden crear más empresas.

¿No estás seguro? Elige `personal`: puedes pasar a `multi` después sin perder datos ([sección 9](#9-cambiar-la-forma-después)). El detalle técnico empieza en la sección 1.

## Contenido

- [¿Cuál elijo?](#cuál-elijo)
- [1. Los dos modos y las cuatro formas](#1-los-dos-modos-y-las-cuatro-formas)
- [2. Forma personal: un SaaS normal (`single`)](#2-forma-personal-un-saas-normal-single)
- [3. Forma equipo: un SaaS con empresas (`multi`)](#3-forma-equipo-un-saas-con-empresas-multi)
- [4. Forma equipo, con planes individuales](#4-forma-equipo-con-planes-individuales)
- [5. Forma agencia](#5-forma-agencia)
- [6. Los interruptores de las empresas, uno por uno](#6-los-interruptores-de-las-empresas-uno-por-uno)
- [7. Tabla de decisión](#7-tabla-de-decisión)
- [8. Elegir la forma al empezar](#8-elegir-la-forma-al-empezar)
- [9. Cambiar la forma después](#9-cambiar-la-forma-después)
- [10. Qué muestra la web en cada forma](#10-qué-muestra-la-web-en-cada-forma)
- [11. Dónde leer más](#11-dónde-leer-más)

## 1. Los dos modos y las cuatro formas

Hay **un** ajuste real, el modo, y unos interruptores que lo acompañan.

| Ajuste | Valores | Qué decide |
|---|---|---|
| `TENANCY.MODE` | `"single"` (por defecto) o `"multi"` | Si existen las empresas. Es una **clave de reinicio**: el proceso la fija al arrancar. `multi` además necesita `MODULES.organizations` encendido. |
| Interruptores `TENANCY.*` | ver la [sección 6](#6-los-interruptores-de-las-empresas-uno-por-uno) | Cómo se comportan las empresas en `multi` (quién las crea, cuántas, asientos, roles propios). Son **en vivo**: un cambio se aplica sin reiniciar. |

El instalador agrupa el modo y los interruptores en cuatro **formas**. La forma no se guarda en ningún sitio: es un atajo que usa el instalador para escribir el modo y los interruptores. El backend le dice a la web con qué forma corre (`saas.shape` en `GET /app/capabilities`): `personal` para `single`, `team` para `multi`, y `agency` para `multi` con `TENANCY.SUB_ACCOUNTS` encendido.

| Forma | Modo | Opción del instalador | En una línea |
|---|---|---|---|
| personal | `single` | `--shape=personal` | Una cuenta es una persona. Sin empresas. |
| equipo | `multi` | `--shape=team` | Las personas crean y se unen a empresas; cada cliente es una empresa. |
| equipo, planes individuales | `multi` | `--shape=team-solo` | Igual que equipo, vendido también a una sola persona (un plan con `members` = 1). La web ve `team`. |
| agencia | `multi` | `--shape=agency` | Una agencia con un espacio para cada cliente, un equipo que entra por reglas y cobro por la agencia o por cada cliente (2.1l.2). |

## 2. Forma personal: un SaaS normal (`single`)

**Qué es.** Una cuenta es una persona. No hay empresas: los datos, el plan y las cuotas pertenecen al **usuario**. Las rutas del módulo `organizations` responden `404`. Es el valor por defecto y el más barato de operar.

**Qué módulos y roles usa.**
- Módulos: el núcleo (login, usuarios, roles, auditoría, privacidad) más los que necesite tu producto: `billing` y `payments` para planes, `email`, `notification`, `ai`, `credits`, etcétera. `organizations` puede quedar encendido (solo funciona en `multi`).
- Roles: el **super admin** (nivel 100, el dueño de la plataforma), el **admin** (nivel 80, el ayudante del super admin) y el **client** (nivel 10, el rol por defecto de toda cuenta nueva). Tus propios roles se crean con `POST /roles` (ver [Roles y permisos](modules/roles-and-permissions.md)).
- Facturación: el dueño de una suscripción es el **usuario** (`current_owner` es el usuario).
- Tus tablas: genéralas con `--personal`, así cada persona ve y cambia solo sus propias filas ([de quién son las filas](core/modules-and-generator.md#de-quién-son-las-filas)).

**Ejemplos de productos.** Una app de notas, un registro de hábitos, una herramienta de finanzas personales, un asistente de escritura con IA para una persona, un acortador de enlaces, un editor de fotos, una app para aprender idiomas.

**Lo que no existe aquí.** Invitaciones, miembros, asientos, roles de empresa, el selector de empresas. Si un día tus clientes preguntan «¿mi equipo puede usarlo junto?», pasas a `multi` ([sección 9](#9-cambiar-la-forma-después)).

## 3. Forma equipo: un SaaS con empresas (`multi`)

**Qué es.** El cliente es una **empresa**. Una persona tiene una cuenta y puede pertenecer a varias empresas; cada empresa tiene sus propios datos, miembros, plan y cuotas. Tenshi aísla los datos de cada empresa por ti: una consulta nunca devuelve filas de otra empresa (una fila de otra empresa es «no encontrada», `404`, nunca `403`).

**Qué cambia respecto a personal.**

| Tema | En `team` |
|---|---|
| Quién crea una empresa | Cualquier cuenta (`POST /organization/add`), si `TENANCY.USERS_CAN_CREATE_ORGANIZATIONS` es `true`. Quien la crea es el **dueño**. Con `false` el producto es solo por invitación: nadie puede iniciar una empresa. |
| Cuántas empresas puede tener una cuenta | `TENANCY.MAX_OWNED_ORGANIZATIONS` (por defecto `5`, `0` = sin límite). Pasarse responde `409` con `reason` `organization_limit`. El super admin de la plataforma no tiene límite. |
| Roles fijos | **Dueño** (`org_owner`, nivel 70: lo hace todo, cierra y transfiere la empresa) y **miembro** (por defecto el rol `client`, nivel 10, `TENANCY.MEMBER_ROLE`). El **admin** pasa a ser el administrador de una empresa (nivel 60, solo permisos de empresa). |
| Roles por empresa | Apagado por defecto (`TENANCY.ORG_CUSTOM_ROLES`). Encendido: cada empresa edita su propia copia de las plantillas de rol y crea roles propios de nivel 11 a 59. Ver [Roles y permisos](modules/roles-and-permissions.md), sección 3.2. |
| Asientos | `TENANCY.SEATS` (por defecto `true`, necesita `billing`): el límite `members` del plan cuenta los miembros activos **más** las invitaciones pendientes. Pasarse responde `402` con `reason` `seats_limit`. |
| Invitaciones | El dueño (o quien tenga el permiso) invita por email: `POST /organization_invitation/add`. El enlace vive `TENANCY.INVITATION_TTL_HOURS` (por defecto 72 horas, máximo 720), se puede reenviar hasta `TENANCY.INVITATION_MAX_RESENDS` veces (por defecto 5) y es para un email y un solo uso. Una cuenta con el email comprobado también ve sus invitaciones pendientes en `GET /me/invitations`. |
| Cierre de una empresa | `DELETE /organization/delete`, por el dueño. Con un periodo pagado por delante, el cierre queda **programado para el último día pagado** (el dueño lo puede deshacer con `POST /organization/close_undo`); si no, cierra al instante. **No se borra nada.** `GET /organization/close_preview` muestra qué pasaría. |
| Facturación | El dueño de una suscripción es la **empresa**: todos los miembros comparten su plan y sus cuotas; cambiar el plan exige el permiso `organization.billing`. Una prueba gratis por cuenta dueña (`PLANS.TRIAL_PER_OWNER_ACCOUNT`). |
| El super admin de la plataforma | Sigue siendo **global** (nivel 100). Para mirar dentro de una empresa entra con `POST /me/organization`; la acción se audita como administrador de plataforma. La plataforma tiene sus propias pantallas para todas las empresas. |
| El token | Un token vale para **una** empresa. Cambiar de empresa (`POST /me/organization`) cierra la sesión actual y abre otra. Al iniciar sesión la persona entra a la última empresa que usó. |
| Salir | `POST /me/organization/leave`. El último dueño no puede salir (`409 last_owner`). |

**`SIGNUP_CREATES_ORGANIZATION`.** En `team` el instalador enciende `TENANCY.SIGNUP_CREATES_ORGANIZATION`. Es una **pista para la web**: después del registro pide el nombre de la primera empresa y la crea (una invitación se salta ese paso). El backend no crea la empresa por sí solo.

**Ejemplos de productos.** Un gestor de proyectos, un chat de equipo, un CRM, una herramienta de facturación para pequeños negocios, un helpdesk, un portal de recursos humanos, una plataforma escolar (una empresa por colegio), una base de conocimiento de empresa con respuestas de IA y créditos por empresa.

## 4. Forma equipo, con planes individuales

Igual que `team`, para un producto que compran equipos **y** una persona sola. La única diferencia está en tus planes: un plan individual tiene el límite `members` = 1, así que una sola persona recibe una empresa de uno. Nada más cambia: el instalador escribe los mismos interruptores que `team` y la web lee `team`.

**Ejemplos de productos.** Una herramienta de diseño con un plan «Solo» y un plan «Equipo»; un control de horas para freelancers y agencias; un alojamiento de podcasts.

## 5. Forma agencia

La forma agencia es una empresa que atiende a sus propios clientes y le da a cada uno un espacio de trabajo bajo ella. Existe (ya no está reservada) desde 2.1l.2: `TENANCY.SUB_ACCOUNTS` la enciende y `TENANCY.SUB_ACCOUNT_BILLING` dice quién paga (`parent`: la suscripción de la agencia, `each`: cada espacio). El equipo de la agencia entra a los espacios por reglas, nunca por membresías copiadas; la gente de un cliente no ve nunca la agencia; un espacio se puede entregar al cliente. Todo está en [Multi-tenant 3.7](modules/multi-tenant.md#37-agencias-espacios-de-cliente-21l2). La marca que una agencia muestra en sus espacios es [Multi-tenant 3.6](modules/multi-tenant.md#36-marca-y-marca-blanca-21l1) (`white_label`). Cuándo elegirla y cuándo alcanza con una tabla de marcas, con un ejemplo completo y sus precios: [Modelos de SaaS](SAAS-MODELS.md#24-agencia-con-espacios-de-cliente).

Lo que existe hoy (2.1p): el rol dueño de una agencia entra a todos los espacios desde el primero (`TENANCY.AGENCY_OWNER_ACCESS`, `"all"` por defecto); un espacio que no cabe en el plan de la agencia queda **en pausa**, nunca se borra, y la agencia elige cuáles quedan (pausar y reanudar); cada empresa dice su `kind` (`agency`, `client` o `standard`) en `GET /me/organizations`, así la web muestra los espacios de cliente desde cualquier empresa; y la consola de plataforma lista cada empresa con su dueño y su tipo. Mira [Multi-tenant 3.8](modules/multi-tenant.md#38-lo-que-agregó-la-21p-ajuste-al-plan-espacios-en-pausa-el-tipo-de-empresa-y-la-consola) y [Billing 3.10](modules/billing.md#310-cuando-lo-que-tienes-no-cabe-en-el-plan-21p).

## 6. Los interruptores de las empresas, uno por uno

Todos están bajo `TENANCY` en `tenshi-config.json`. Aplican solo en `multi` (`GET /app/capabilities` muestra `false` para ellos en `single`). Todos son en vivo excepto `MODE`.

| Clave | Por defecto | Significado |
|---|---|---|
| `MODE` | `"single"` | `"single"` o `"multi"`. Clave de reinicio. Un valor desconocido (un error de tipeo como `"mutli"`) detiene el arranque. |
| `OWNER_ROLE` | `"org_owner"` | Código del rol de sistema de los dueños de una empresa. |
| `MEMBER_ROLE` | `ROLES.CLIENT_ROLE` | Rol de un miembro nuevo cuando la invitación no nombra uno. |
| `INVITATION_TTL_HOURS` | `72` | Horas durante las que se puede aceptar una invitación (1 a 720). |
| `INVITATION_MAX_RESENDS` | `5` | Cuántas veces se puede reenviar una invitación (0 a 50). |
| `USERS_CAN_CREATE_ORGANIZATIONS` | `true` | Si una cuenta puede crear empresas. Apagado: `403` `creation_not_allowed`. Apagarlo no borra nada. |
| `MAX_OWNED_ORGANIZATIONS` | `5` | Máximo de empresas que puede tener una cuenta. `0` = sin límite. |
| `SIGNUP_CREATES_ORGANIZATION` | `false` (el instalador pone `true` en las formas de equipo) | Pista para la web: pedir la primera empresa después del registro. |
| `SEATS` | `true` | El límite `members` del plan cuenta miembros más invitaciones pendientes. Necesita `billing`. |
| `ORG_CUSTOM_ROLES` | `false` | Cada empresa edita sus plantillas de rol y crea roles propios. |
| `ORG_BRANDING` | `"off"` | `off`, `basic` (logo, color, nombre para mostrar) o `white_label` (además oculta «powered by», un slug, el nombre del remitente). [Multi-tenant 3.6](modules/multi-tenant.md#36-marca-y-marca-blanca-21l1). |
| `CUSTOM_DOMAINS` | `false` | Una empresa con marca blanca abre la aplicación en un dominio suyo (`app.agency.com`). Necesita `CUSTOM_DOMAIN_TARGET`. [Multi-tenant 3.9](modules/multi-tenant.md#39-dominio-propio-21q). |
| `SUB_ACCOUNTS` | `false` | La forma agencia: espacios de cliente bajo una empresa. [Multi-tenant 3.7](modules/multi-tenant.md#37-agencias-espacios-de-cliente-21l2). |
| `SUB_ACCOUNT_BILLING` | `"parent"` | `parent` (paga la agencia) o `each` (paga cada espacio). Solo se lee con `SUB_ACCOUNTS` encendido. |
| `SUB_ACCOUNT_CREDITS` | `"shared"` | `shared` (los créditos de la agencia pagan la IA de los clientes que cubre) u `own` (cada cliente compra los suyos). |
| `AGENCY_OWNER_ACCESS` | `"all"` | `all`: el primer espacio le da al rol dueño de la agencia el rol admin en todos los espacios (una regla editable); `none`: ninguna regla hasta que alguien escriba una. Solo se lee con `SUB_ACCOUNTS` encendido. |

La tabla completa, con el tipo y si cada clave es en vivo, está en [Configuración](CONFIGURATION.md#tenancy). Apagar un interruptor nunca borra datos: al encenderlo otra vez todo vuelve.

## 7. Tabla de decisión

| Si tu producto... | Elige | Por qué |
|---|---|---|
| lo usa una persona, con sus propios datos y su propio plan | `personal` | Lo más simple y barato; sin aislamiento que pagar. |
| se vende a negocios, colegios o equipos que comparten datos | `team` | Cada cliente es una empresa con miembros, roles, asientos y un plan. |
| lo compran equipos y también personas solas | `team-solo` | Una empresa de uno para el plan individual; el mismo producto para ambos. |
| deja que una persona trabaje para varios clientes (un consultor, una agencia) | `team` | Una cuenta puede pertenecer a varias empresas y cambiar entre ellas. |
| debe ser solo por invitación (sin crear empresas por cuenta propia) | `team` con `USERS_CAN_CREATE_ORGANIZATIONS` = `false` | Tú creas las empresas; las personas solo se unen. |
| cada cliente necesita sus propios roles | `team` con `ORG_CUSTOM_ROLES` = `true` | Cada empresa edita sus roles. |
| tiene planes para una cantidad de personas («Pro: hasta 10») | `team` con `SEATS` = `true` y un plan con el límite `members` | Los asientos cuentan miembros e invitaciones pendientes. |
| cobra por cada persona del equipo | `team` con `SEATS` = `true` y un precio con `per_seat` | La empresa compra asientos y paga precio × asientos ([Facturación 3.12](modules/billing.md#312-cobro-por-asiento-21r)). |
| tendrá espacios de cliente bajo una agencia | `agency` | Espacios de cliente, un equipo que entra por reglas, cobro por la agencia o por cada cliente. |
| no estás seguro | `personal` | Puedes pasar a `multi` después sin perder datos ([sección 9](#9-cambiar-la-forma-después)). |

## 8. Elegir la forma al empezar

Con la entrevista, ejecuta `npm run tenshi init` (o la skill `tenshi-init` con un agente de IA; `tenshi-saas-shape` te pregunta quién inicia sesión y quién paga, también en un proyecto que ya existe: [Las skills](SKILLS.md)). Primero pregunta el atajo (*Basic*, *SaaS*, *SaaS with AI*, *Choose one by one*), luego «What kind of SaaS is it?» con las cuatro formas y, para cualquier forma `multi`, «May each company edit the role templates and create its own roles?». Los atajos *SaaS* y *SaaS with AI* incluyen el módulo `organizations`; con *Basic* o *Choose one by one* agrégalo tú si eliges una forma `multi` (`--modules=organizations`), porque `multi` lo necesita.

Sin preguntas (un script o un agente), usa las opciones o un archivo de respuestas (sin secretos en ninguno):

```bash
# un SaaS normal, una cuenta = una persona
npm run tenshi init -- --yes --name=my-app --db-name=my_app --db-user=tenshi --preset=saas --shape=personal

# un SaaS con empresas, cada empresa edita sus roles
npm run tenshi init -- --yes --name=my-app --db-name=my_app --db-user=tenshi --preset=saas --shape=team --custom-roles=true
```

Lo mismo en un archivo de respuestas (`npm run tenshi init -- --yes --answers=./answers.json`):

```json
{ "preset": "saas", "shape": "team", "customRoles": true }
```

Reglas que el instalador comprueba:
- `--tenancy=single|multi` y `--shape` van juntos: si dices solo uno, el otro lo sigue (`single` es `personal`; `multi` es `team`). `personal` necesita `single`; las otras tres necesitan `multi`.
- `--custom-roles` necesita `multi`.
- `multi` necesita el módulo `organizations` (las empresas): si el atajo o `--modules` no lo incluye, el instalador **lo prende por ti, con lo que necesita, y lo dice** («organizations was turned on because tenancy "multi" needs it»). Si el proyecto no tiene ese módulo se detiene con un mensaje claro y no escribe nada.
- Escribe siempre `TENANCY.MODE` y, para `multi`, los interruptores de la forma: `SIGNUP_CREATES_ORGANIZATION` (`true` en toda forma menos `personal`), `SEATS` (`true`), `SUB_ACCOUNTS` (`true` solo en `agency`) y `ORG_CUSTOM_ROLES`. Las claves que no nombra conservan su valor por defecto.

Lo que el instalador escribió para un proyecto `team`:

```json
{
  "TENANCY": {
    "MODE": "multi",
    "SIGNUP_CREATES_ORGANIZATION": true,
    "SEATS": true,
    "SUB_ACCOUNTS": false,
    "ORG_CUSTOM_ROLES": false
  },
  "MODULES": { "organizations": true, "billing": true }
}
```

## 9. Cambiar la forma después

El mismo esquema de base de datos sirve a los dos modos: el módulo `organizations` crea sus tablas en toda instalación y la columna `tenant_id` de las tablas de empresa siempre existe (vacía en `single`). Cambiar el modo es entonces un cambio de **datos**, que hacen cuatro comandos. Todos leen la configuración activa, escriben una **copia de seguridad** (`.sql`, en `backups/` o en la carpeta de `--backup-dir=`) de las tablas que cambian antes de tocar nada, te piden escribir una frase de confirmación (o la toman de `--confirm="..."` en un script) y nunca borran una fila.

| Comando | Qué hace |
|---|---|
| `npm run tenancy:status` | Solo lectura. Muestra el modo configurado, el número de empresas, por cada tabla de empresa cuántas filas no tienen empresa y cuántas cuentas no son miembro de la empresa por defecto. Ejecútalo antes y después de cualquier otro. |
| `npm run tenancy:to-multi` | De `single` a `multi`, **con la estrategia que elijas**: `--strategy=shared` (una empresa para todos) o `--strategy=per-user` (una empresa por cliente). Sin `--strategy` una terminal pregunta y un script se detiene diciendo las dos. Escribe una copia y luego, en una transacción: con `shared` crea la **empresa por defecto** (o reutiliza la única que haya), llena con ella la columna de empresa vacía de cada tabla de empresa, hace **miembro a cada cuenta** con su rol actual y da el **rol de dueño** al dueño; con `per-user` da **a cada cuenta que no es el super admin y aún no está en una empresa una empresa propia** (con el nombre de la cuenta, y la cuenta como dueña) y pasa las filas de cada cuenta a su empresa (mira «Qué estrategia» abajo). Las dos convierten el rol admin en administrador de una empresa (nivel 60, solo permisos de empresa) y **pasa los registros de cobro de cada usuario a la empresa de la que ese usuario es dueño** (paso 6 más abajo). Confirmación: `migrate to multi`. Opciones: `--strategy=`, `--owner=<email>` y `--name="Mi empresa"` (solo para `shared`; dueño por defecto: el super admin activo más antiguo), `--backup-dir=`. Se puede repetir: solo llena lo que aún está vacío. |
| `npm run tenancy:to-single` | De `multi` a `single`. **Se rechaza mientras haya más de una empresa** (sus filas se mezclarían): ciérralas o únelas antes. Con una o ninguna escribe una copia devuelve al rol admin su forma de `single` (nivel 80, sus permisos) y **pasa los registros de cobro de la empresa a su dueño**. Confirmación: `migrate to single`. La empresa y sus miembros quedan en las tablas. |

**Pasar a `multi`, paso a paso.**

1. Comprueba que el módulo está encendido (`npm run tenshi module status`; `organizations` debe estar encendido: `npm run tenshi module enable organizations` si el proyecto empezó como `single` sin él) y que tienes una copia de la base de datos en la que confías.
2. `npm run tenancy:status`: lee cuántas filas y cuentas se verán afectadas.
3. `npm run tenancy:to-multi -- --strategy=shared --owner=owner@example.com --name="Mi empresa"` (o `--strategy=per-user`; mira «Qué estrategia» abajo) y escribe `migrate to multi` cuando lo pida. Anota el archivo de copia que muestra.
4. Edita `tenshi-config.json`: `TENANCY.MODE` a `"multi"` (y los interruptores de la forma que quieras: `SIGNUP_CREATES_ORGANIZATION`, `SEATS`, `ORG_CUSTOM_ROLES`). **Reinicia** la app: el modo se fija al arrancar.
5. Comprueba: `npm run tenancy:status` otra vez (sin filas sin empresa), luego inicia sesión como dueño y lee `GET /me/context` (`organization` es la empresa por defecto) y `GET /app/capabilities` (`tenancy: "multi"`, `saas.shape: "team"`).
6. **Suscripciones y créditos.** En `multi` el dueño de una suscripción es la empresa, así que `to-multi` pasa, en la misma transacción, lo que posee un **usuario** a la empresa de la que ese usuario es **dueño**: la suscripción vigente (con sus cambios y periodos), los contadores de uso, la prueba gratis, los cupones canjeados y la billetera de créditos (con su libro). Es un `UPDATE` de las columnas de dueño: no se borra nada, y correrlo otra vez no mueve más. Imprime un resumen de los dueños que movió. **Nunca adivina**: un dueño sin respuesta clara conserva todos sus registros donde estaban y sale en el resumen, en «Left as they are», para que **tú** decidas. Los casos: un usuario que **no** es dueño de ninguna empresa (un miembro común: en un SaaS simple casi todos, porque la empresa por defecto tiene un solo dueño), un usuario dueño de **varias**, una empresa con **varios dueños**, y dos lados que ya tienen el mismo tipo de registro (dos suscripciones vigentes, dos billeteras, dos pruebas o el mismo contador de un periodo: no se mezclan). Para esos, dale a la empresa su plan a mano (`POST /me/subscription` como su dueño) o arregla los datos (por ejemplo, deja un solo dueño) y corre `to-multi` otra vez. Después revisa tus planes (un plan con el límite `members` si quieres asientos). Si el producto aún no tiene clientes que paguen, no hay nada que mover.

**Qué estrategia.** `npm run tenancy:status` muestra qué haría cada una (cuántas empresas, cuántas filas por tabla, en qué se detendría) antes de que elijas. `per-user` necesita que cada módulo diga **de quién es una fila** (`ownedBy` en su `tenantEntities`: la columna con la cuenta, o el padre que la fila sigue; los módulos que trae Tenshi y el código que escribe el generador ya lo hacen). Una tabla con filas sin empresa y sin dueño declarado detiene el movimiento, y el mensaje dice qué declarar o que uses `shared`. Las filas cuya cuenta no existe, está borrada o es el super admin quedan sin empresa y se listan. Detalle: [Multi-tenant, sección 3.4](modules/multi-tenant.md#34-pasar-una-app-existente-a-multi-tenant).

**Volver a `single`, paso a paso.** `npm run tenancy:status` (una empresa o ninguna), `npm run tenancy:to-single`, escribe `migrate to single`: además del rol admin, los registros de cobro de la empresa vuelven a su dueño (el usuario; su `tenant_id` queda vacío otra vez), con las mismas reglas y el mismo resumen (una empresa sin dueño activo o con varios, o un usuario que ya tiene una suscripción vigente, billetera, prueba o contador del mismo periodo, queda como está y se lista). Luego pon `TENANCY.MODE` en `"single"` y reinicia. Los miembros quedan en su tabla y las rutas de empresas vuelven a responder `404`.

**Lo que no se puede deshacer.**
- Existe una copia, pero Tenshi **no tiene un comando que la restaure**: es tu red de seguridad para una persona con acceso a la base de datos, no un botón de deshacer.
- `to-single` se rechaza con más de una empresa: cuando las empresas son varias no puedes volver atrás sin cerrarlas o unirlas tú antes (cerrar no borra nada).
- Tras `to-multi`, las cuentas nuevas ya no están solas: necesitan una empresa (la web la pide, o una invitación). Las cuentas anteriores son todas miembros de la empresa por defecto.
- El modo necesita reinicio, y la web lee el modo nuevo en `GET /app/capabilities` en unos segundos (la respuesta se guarda 5 segundos).
- Los interruptores (`SEATS`, `ORG_CUSTOM_ROLES`, `USERS_CAN_CREATE_ORGANIZATIONS`) se pueden encender y apagar en cualquier momento y nunca borran datos.

## 10. Qué muestra la web en cada forma

Tenshi Frontend (la web que acompaña a Tenshi) **se adapta sola**: lee dos respuestas públicas del backend y las sigue; no configuras la web por forma. Las respuestas son:

- `GET /app/capabilities` (sin iniciar sesión): `tenancy` (`single` o `multi`) y `saas` con `shape`, `signup_creates_organization`, `users_can_create_organizations`, `max_owned_organizations`, `seats`, `org_custom_roles`, `org_branding`, `custom_domains`, `sub_accounts`.
- `GET /me/context` (con sesión): el usuario, el rol, los permisos, la empresa activa (`organization`, `null` sin ninguna), `can_create_organization` (y `create_organization_denied` con el motivo cuando es `false`) y `pending_invitations`.

El único ajuste de archivo de la web es `SAAS.SHAPE` de `tenshi-frontend-config.json` (`"auto"` por defecto, que sigue al backend). `"personal"` o `"team"` se usan solo cuando el backend no responde, y el backend siempre gana.

| Pantalla o área | `personal` | `team` |
|---|---|---|
| Registro | Crea la cuenta y entra. | Crea la cuenta y luego el paso de **bienvenida** pide el nombre de la primera empresa (cuando `signup_creates_organization` está encendido y la persona llegó sin invitación). Con una invitación se une a esa empresa. |
| Selector de empresas | No se muestra. | Lista las empresas de la cuenta (`GET /me/organizations`) y cambia de empresa (`POST /me/organization`); enlaza a las invitaciones pendientes. |
| Bienvenida (`/welcome`) | No se muestra. | Para una cuenta que aún no está en ninguna empresa: un paso, el nombre de la empresa (cuando `can_create_organization` está encendido). Las invitaciones que esperan a la cuenta se listan sobre el formulario. Si la cuenta no puede crear empresas (solo por invitación), dice que espera una invitación. |
| Mi cuenta, luego Empresas (`/account/companies`) | No se muestra (responde no encontrado). | Las empresas de la cuenta (la misma lista del selector) y, debajo, las invitaciones que la esperan: aceptar una entra a esa empresa. |
| Configuración de la empresa (`/org/settings`) | No se muestra. | La pestaña General (el nombre de la empresa, solo lectura sin el permiso para editar) y la zona de peligro: salir de la empresa y, para el dueño, cerrarla (con el aviso y el deshacer de un cierre programado). |
| Miembros, invitaciones, roles de la empresa, facturación de la empresa | No se muestran. | El menú muestra cada área solo a un rol que tiene su permiso (`organization.member_read`, `organization.role_manage`, `organization.billing`...); el área de roles además necesita `org_custom_roles` encendido. |
| Área de plataforma (`/platform/...`) | Usuarios, roles, auditoría y notificaciones, para los roles de plataforma. | Lo mismo, más la lista de **todas las empresas** de la plataforma. |
| Facturación | El plan del usuario. | El plan de la empresa; solo quien tiene `organization.billing` lo cambia. |
| Menús y botones | Salen de los permisos de `GET /me/context`. | Igual, con los permisos del rol **dentro de la empresa activa**. |

Si un proyecto apaga un interruptor (por ejemplo `USERS_CAN_CREATE_ORGANIZATIONS` en `false`), la web oculta «crear empresa» sola en la siguiente lectura de las capacidades y muestra el motivo de `create_organization_denied`; el backend juzga cada petición de todos modos.

## 11. Dónde leer más

- [Modelos de SaaS](SAAS-MODELS.md): cada modelo con un producto real, sus interruptores, cómo cobrar, qué se puede y qué no.
- [Qué puedes construir con Tenshi](WHAT-YOU-CAN-BUILD.md): lo mismo para quien decide el negocio, sin palabras técnicas.
- [Multi-tenant (organizaciones)](modules/multi-tenant.md): aislamiento, miembros, invitaciones, cierre, lo que se agregó en 2.1, pruebas para estudiar.
- [Roles y permisos](modules/roles-and-permissions.md): niveles, alcances, roles por empresa.
- [Configuración](CONFIGURATION.md#tenancy): cada clave de `TENANCY` y si es en vivo.
- [Facturación](modules/billing.md): quién es dueño de una suscripción en cada modo, asientos y pruebas.
- [Primeros pasos](GETTING-STARTED.md): el instalador y sus atajos.
- [Autenticación](modules/auth.md): `GET /me/context` y el registro.
