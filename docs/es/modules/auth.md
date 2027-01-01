# Autenticación y OAuth

> **Módulos cubiertos:** `auth`, `oauth`, `users`
> **Nivel:** intermedio  ·  **Tiempo de lectura:** 18 min
> English: [original](../../en/modules/auth.md)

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

La autenticación responde una pregunta: **¿quién está llamando?** El módulo `users` guarda las cuentas, el módulo `auth` permite que una persona se registre, inicie sesión, refresque la sesión y cierre sesión, y el módulo `oauth` agrega «Iniciar sesión con Google, GitHub o LinkedIn».

Después de iniciar sesión, el cliente recibe dos tokens **JWT** (un texto firmado que dice quién eres): un **token de acceso** corto para cada petición y un **token de refresco** más largo para obtener un nuevo token de acceso. Cada inicio de sesión también abre una **sesión** (una fila en `user_sessions`), así puedes ver dónde está abierta una cuenta y cerrar una sesión a la vez.

## 2. Un ejemplo pequeño y completo

Toda petición necesita el encabezado `x-api-key` (la llave de tu app). Las peticiones de una persona con sesión iniciada también envían `Authorization: Bearer {{access_token}}`.

**Paso 1. Registrarse.** La cuenta queda pendiente hasta que la persona abre el enlace que se le envió por correo.

```bash
curl -X POST http://localhost:3000/auth/register \
  -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "first_name": "Example", "last_name": "Owner", "email": "owner@example.com", "password": "Valid#Pass1" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "email": "ana@example.com" },
  "info": "Check your email to activate the account"
}
```

**La política de contraseñas** (`AUTH.PASSWORD_POLICY`, mira [la política](#la-política-de-contraseñas)) y **la regla del correo** (`EMAIL_REGEX` en `tenshi/data/json/regex.json`) se aplican en el registro, crear y editar usuario, restablecer la contraseña y las invitaciones (la regla del correo; la política es para las contraseñas):

- Una contraseña cumple la política de abajo: por defecto de 8 a 128 caracteres con una minúscula, una mayúscula, un dígito y un **símbolo: todo lo que no sea letra, dígito ni espacio** (`- _ . + = ~ ? ¡ €`, no solo `!@#`), de cualquier alfabeto (`Ñandú2026?` es válida), sin el nombre ni el correo de la persona. Una contraseña rechazada responde `400` con las reglas que falló, y nunca repite el valor.
- Un correo tiene como máximo 254 caracteres, como máximo 64 antes de la `@`, sin punto al inicio o al final del nombre y sin `..`, y un dominio de etiquetas de 1 a 63 caracteres con un TLD de 2 letras o más (`xn--` sirve). Se recorta y su dominio se baja a minúsculas antes de revisarlo y guardarlo.
- **El login no valida la complejidad**: solo que la contraseña no esté vacía y tenga como máximo `AUTH.PASSWORD_POLICY.MAX_LENGTH` caracteres (128 por defecto; una más larga responde como una contraseña mala). Una cuenta hecha con una regla anterior sigue pudiendo entrar, y el error nunca dice cuál es la regla.
- `npm run setup`, `config check` y el arranque en producción revisan `SUPER_ADMIN.USER_EMAIL` y `SUPER_ADMIN.PASSWORD` con las mismas reglas (la contraseña, con la política), y dicen qué falta sin imprimir el valor.
- El documento OpenAPI da a estos campos `pattern`, `minLength` y `maxLength` (`x-pattern-flags: "u"` para la contraseña), para que un front end valide antes de enviar.

Mientras no se abra el enlace, un inicio de sesión responde `401` con `"Incorrect email, user name or password"`: el mismo texto que una contraseña incorrecta (mira la sección 5). El enlace es `GET /confirmation_register/{{register_token}}` y funciona una sola vez (`info: "Register Successful"`).

**Paso 2. Iniciar sesión.**

```bash
curl -X POST http://localhost:3000/auth/login \
  -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "email": "ana@example.com", "password": "Valid#Pass1" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "access_token": "<access-token>",
    "refresh_token": "<refresh-token>",
    "screens_access": ["ORGANIZATIONS", "PRODUCTS"]
  },
  "info": "Login Successful"
}
```

| Campo | Significado |
|-------|---------|
| `access_token` | Se envía como `Authorization: Bearer ...`. Dura `JWT.MAIN_TOKEN.EXPIRE` (por defecto 1 hora). |
| `refresh_token` | Solo sirve para obtener un nuevo token de acceso. Dura `JWT.REFRESH_TOKEN.EXPIRE` (por defecto 1 día). |
| `screens_access` | Los permisos `ui.*` del rol, como nombres de pantallas, para que un front end sepa qué menús mostrar. Los valores dependen de tus roles. |

El token de acceso es un JWT. Su **cuerpo** (payload; la parte del medio, que cualquiera puede leer y nunca es secreta) se ve así:

```json
{ "id": "f2481af6-e14c-492f-a1ec-40939be707b8", "email": "ana@example.com", "role": "CUSTOMER",
  "sid": "c9c81557-da96-46f0-bc55-696bb783c41b", "iat": 1795997188, "exp": 1796027188 }
```

`sid` es el id de la sesión de este inicio de sesión. En una app [multi-tenant](multi-tenant.md) el cuerpo también tiene `org` y `org_role`.

**Paso 3. Refrescar.** Cuando el token de acceso expira, envía el token de refresco en el **cuerpo** (nunca en la URL):

```bash
curl -X POST http://localhost:3000/auth/refresh_token \
  -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "refresh_token": "{{refresh_token}}" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "access_token": "<access-token>" },
  "info": "Refresh Token Successful"
}
```

**Paso 4. Ver mis sesiones y luego cerrar sesión.**

```bash
curl http://localhost:3000/me/sessions \
  -H "Authorization: Bearer {{access_token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": [
    {
      "id": "c9c81557-da96-46f0-bc55-696bb783c41b",
      "method": "password",
      "organization_id": null,
      "provider": null,
      "two_factor": false,
      "ip_address": "127.0.0.1",
      "user_agent": null,
      "device": null,
      "started_at": "2026-11-30T00:06:28.000Z",
      "last_activity_at": "2026-11-30T00:06:28.000Z",
      "expires_at": "2026-12-01T00:06:28.000Z",
      "ended_at": null,
      "end_reason": null,
      "active": true,
      "current": true
    }
  ],
  "info": "Get Entries Successful",
  "pagination": { "total": 1, "page": 1, "size": 50, "total_pages": 1 }
}
```

| Campo | Significado |
|-------|---------|
| `method` / `provider` | Cómo empezó la sesión: `password`, `oauth` (con `provider`), o `switch` (un cambio de organización). |
| `two_factor` | `true` cuando el inicio de sesión usó el segundo paso ([guía de 2FA](two-factor.md)). |
| `device`, `user_agent`, `ip_address` | De dónde vino (`device` viene del encabezado `device-info`; sin él, se lee del navegador en palabras, como `Chrome · Windows`). |
| `expires_at` | Cuándo muere el token de refresco de esta sesión. |
| `ended_at`, `end_reason` | Se llenan cuando la sesión se cerró (`logout`, `revoked`, `organization_switched`...). Cuando un administrador suspende o cierra la cuenta (`PUT /user/edit`), todas las sesiones terminan al momento, con `account_suspended` o `account_closed`; cuando le pone otra contraseña, con `password_changed`. |
| `current` | `true` para la sesión del token que está preguntando. |

```bash
curl -X POST http://localhost:3000/auth/logout \
  -H "Authorization: Bearer {{access_token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" -d '{ "refresh_token": "{{refresh_token}}" }'
```

```json
{ "status": { "id": 1, "message": "Success", "http_code": 200 }, "data": null, "info": "Logout Successful" }
```

Justo después, el mismo token de acceso está muerto (no espera a su `exp`):

```json
{ "status": { "id": 4, "message": "Unauthorized", "http_code": 401 }, "data": null, "info": "Your session is not valid or has expired: sign in again, or renew it with the refresh token" }
```

Cuando la sesión se cerró **a propósito**, el mismo `401` dice por qué en `data.reason`, para que la página de entrar se lo diga a la persona (quien tiene el token estaba en esa sesión, así que no le dice nada a un extraño):

| `data.reason` | La sesión terminó porque |
|---|---|
| `session_closed` | la persona la cerró desde otro dispositivo (`revoked_by_user`, `logout_all`) |
| `session_closed_by_admin` | un administrador la cerró (`revoked_by_admin`) |
| `password_changed` | la contraseña cambió o se restableció |
| `account_suspended` | un administrador suspendió la cuenta |

Cualquier otro final (salir en este dispositivo, cambiar de empresa, un token vencido) responde `"data": null`.

### Inicio de sesión social (OAuth)

Con el módulo `oauth` activo y un proveedor encendido (`OAUTH.PROVIDERS.GOOGLE.ENABLED`, su `CLIENT_ID`, `CLIENT_SECRET` y `REDIRECT_URI`), el front end envía el navegador a Tenshi, y Tenshi lo envía al proveedor. Los tokens nunca viajan en una URL: el front end recibe un **código** de un solo uso y lo intercambia con un POST.

```mermaid
sequenceDiagram
    participant B as Navegador (front end)
    participant T as Tenshi
    participant P as Proveedor (Google...)
    B->>T: GET /auth/oauth/google/start?client_state=VALOR
    T-->>B: 302 al proveedor (state, nonce, desafío PKCE)
    B->>P: la persona inicia sesión y acepta
    P-->>B: 302 a /auth/oauth/google/callback?code&state
    B->>T: GET /callback
    T->>P: intercambia el código + verificador PKCE + secreto del cliente
    P-->>T: id_token (firmado)
    T-->>B: 302 a OAUTH.FRONTEND_REDIRECT_URL?code=UN-SOLO-USO
    B->>T: POST /auth/oauth/exchange { code, client_state }
    T-->>B: access_token + refresh_token
```

Los tres pasos de abajo son reales, ejecutados contra un proveedor falso que las pruebas levantan en `127.0.0.1` (nada sale de la máquina). El proveedor Google de Tenshi es el mismo código que habla con Google.

**1. Inicio** (`GET /auth/oauth/google/start?client_state=<valor-aleatorio>`, ver *Atar el inicio de sesión al cliente* abajo). La respuesta es un `302` cuyo `Location` es la página de inicio de sesión del proveedor con estos parámetros de consulta:

```json
{
  "location_path": "/authorize",
  "params": {
    "response_type": "code",
    "client_id": "<client-id>",
    "redirect_uri": "http://localhost:3000/auth/oauth/google/callback",
    "scope": "openid email profile",
    "state": "<state>",
    "nonce": "<nonce>",
    "code_challenge": "<code_challenge>",
    "code_challenge_method": "S256",
    "prompt": "select_account"
  }
}
```

**2. Callback.** El proveedor envía el navegador a Tenshi con `code` y `state`. Tenshi responde un `302` hacia tu front end:

```text
http://localhost:3001/oauth/callback?code=<exchange-code>&provider=google
```

Si algo falla (un `state` desconocido o ya usado, la persona presionó «cancelar»), la redirección trae `?error=invalid_state&provider=google` en lugar de un código.

**3. Intercambio.**

```bash
curl -X POST http://localhost:3000/auth/oauth/exchange \
  -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "code": "{{exchange_code}}", "client_state": "{{client_state}}" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "access_token": "<access-token>",
    "refresh_token": "<refresh-token>",
    "screens_access": ["ORGANIZATIONS", "PRODUCTS"]
  },
  "info": "Login Successful"
}
```

El mismo código por segunda vez da `401`: `"The login code expired or was already used: start the login with the provider again"`. Una persona con sesión iniciada puede vincular otro proveedor (ver *Vincular un proveedor* abajo), listarlos con `GET /auth/oauth/identities` y desvincular con `DELETE /auth/oauth/:provider`:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": [
    { "provider": "google", "email": "ana@example.com", "email_verified": true,
      "created_date": "2026-11-30T00:07:57.000Z", "last_login_at": "2026-11-30T00:07:57.000Z" }
  ],
  "info": "Get Entries Successful"
}
```

#### Atar el inicio de sesión al cliente (`client_state`, obligatorio)

Todo inicio de sesión con un proveedor lleva un `client_state`: un valor aleatorio que **el cliente genera y guarda**, y envía dos veces. Ata el inicio de sesión al cliente que lo empezó, de modo que un código de un solo uso que otra persona robe o reciba no se pueda canjear por tokens. El valor tiene de 16 a 128 caracteres de `A-Z a-z 0-9 . _ ~ -`.

```text
GET  /auth/oauth/google/start?client_state=<valor-aleatorio>
POST /auth/oauth/exchange   { "code": "<codigo-de-exchange>", "client_state": "<valor-aleatorio>" }
```

- **En `start`** es obligatorio: sin él, o con un valor que no tiene de 16 a 128 caracteres seguros para URL, la respuesta es `400` con `data.reason` `invalid_client_state`.
- **En `exchange`** es obligatorio y debe ser el mismo valor: otro valor, o ninguno, responde `401` (`data.reason` `invalid_code`) y quema el código, como un código equivocado.
- Tenshi guarda solo el SHA-256 del valor (junto con el código de exchange) y nunca se lo envía al proveedor.
- Vincular un proveedor a una cuenta (`/link` y `link/confirm`) no lo usa: ya está atado a la sesión que lo pidió.

**Tenshi Frontend** genera el valor, lo guarda en `sessionStorage` y lo envía por ti. Un cliente que no es una página web (una app móvil, una herramienta de línea de comandos) hace los mismos tres pasos por su cuenta:

1. Generar un valor aleatorio con el generador seguro de la plataforma, antes de abrir la página de inicio de sesión.
2. Guardarlo donde la app lo pueda leer de nuevo (en memoria mientras el inicio de sesión está abierto, o en el almacenamiento seguro del sistema) y ponerlo en la dirección de `start`.
3. Cuando vuelva el código, enviarlo con el mismo valor a `exchange`; después olvidar el valor.

```ts
// Una herramienta de línea de comandos o una app (Node.js): un valor por intento de inicio de sesión
import { randomBytes } from "node:crypto";

const clientState = randomBytes(32).toString("base64url");     // 43 caracteres, seguros para URL
const startUrl = `https://api.example.com/auth/oauth/google/start?client_state=${clientState}`;
// 1. Abrir startUrl en el navegador del sistema. 2. La persona inicia sesión y la redirección trae ?code=...
// 3. Enviar el código con el mismo valor:
const answer = await fetch("https://api.example.com/auth/oauth/exchange", {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-api-key": API_KEY },
  body: JSON.stringify({ code, client_state: clientState }),
});
```

#### Vincular un proveedor (atado a la sesión)

Una persona con sesión vincula otro proveedor en tres pasos. El callback **nunca vincula**: entrega un código, y la cuenta se vincula solo cuando la sesión que lo pidió lo confirma. Si alguien le manda su propio enlace de vinculación a otra persona, quien lo abre no puede dejar su cuenta del proveedor en la cuenta del que lo mandó.

```text
POST /auth/oauth/google/link          (JWT)  ->  { "authorization_url": "..." }   el navegador la abre
GET  /auth/oauth/google/callback             ->  302 OAUTH.FRONTEND_REDIRECT_URL?code=<codigo-de-vinculacion>&mode=link&provider=google
POST /auth/oauth/link/confirm         (JWT)  { "code": "<codigo-de-vinculacion>" }  ->  { "provider": "google" }
```

El código de vinculación sirve una vez y vive `OAUTH.EXCHANGE_CODE_TTL_SECONDS` (solo se guarda su SHA-256). `confirm` vincula solo cuando el usuario del JWT es quien empezó la vinculación: si no, `403` (`link_session_mismatch`), no se vincula nada y el código se quema. Sin `OAUTH.FRONTEND_REDIRECT_URL` el callback responde `{ code, mode, provider }` como JSON. En 2.0 el callback de una vinculación redirigía con `?linked=<proveedor>` y vinculaba de inmediato: esa redirección ya no existe (ver [UPGRADING](../UPGRADING.md)).

#### Una cuenta por proveedor, y el aviso

Un usuario tiene **una** cuenta por proveedor (índice único `(user_id, provider)`). Vincular una segunda cuenta de Google responde `409` (`provider_already_linked`); desvincula la primera antes. Cuando un proveedor se vincula a una cuenta que **ya existía** (por correo verificado en un inicio de sesión, o al confirmar una vinculación) su dueño recibe el correo `oauthLinkedEmail`, en su idioma (`en` o `es`): qué proveedor, cuándo y qué hacer si no fue él. Una cuenta nueva creada por inicio de sesión social no recibe ninguno. El evento `oauth.linked` lleva `method` (`signup`, `email` o `link`) y la auditoría lo guarda.

#### Los códigos de los errores

Las rutas que responden JSON ponen un código estable en `data.reason` (el texto puede cambiar o traducirse; muestra tu propio texto por cada código). El callback redirige con `?error=<código>`.

| Código | Dónde | Significado |
|--------|-------|-------------|
| `disabled` | start, link (404) | `MODULES.oauth` o `OAUTH.PROVIDERS.<NAME>.ENABLED` está apagado |
| `unknown_provider` | start, link (404) | no hay un proveedor registrado con ese nombre |
| `not_configured` | start, link (503) | está encendido pero le falta `CLIENT_ID`, `CLIENT_SECRET` o `REDIRECT_URI` |
| `invalid_client_state` | start (400) | falta el `client_state` o no tiene de 16 a 128 caracteres seguros para URL |
| `invalid_code` | exchange, confirm (401) | el código no existe, ya se usó, venció, es de otra clase, o falta el `client_state` o no coincide |
| `link_session_mismatch` | confirm (403) | la vinculación la empezó otra sesión |
| `identity_in_use` | confirm (409), `?error=` | esa cuenta del proveedor es de otro usuario |
| `provider_already_linked` | confirm (409), `?error=` | la cuenta ya tiene una cuenta de ese proveedor |
| `not_linked`, `last_login_method` | unlink (404, 409) | el proveedor no está vinculado / es la única forma de entrar |
| `account_disabled` | confirm (403), `?error=` | la cuenta está suspendida, cerrada o eliminada |
| `access_denied`, `invalid_state`, `provider_error`, `invalid_id_token`, `email_missing`, `email_not_verified`, `signup_disabled`, `role_not_allowed` | `?error=` | la persona canceló, el `state` no es válido, falló el proveedor, su token no pasó una revisión, no hay correo verificado, el registro está apagado, `OAUTH.DEFAULT_ROLE` no es público |

### Registrar tu propio proveedor de inicio de sesión

Los proveedores son un **registro** (Strategy + Registry, la idea de Passport.js y Auth.js): las rutas, las cuentas, las sesiones y el 2FA le preguntan al registro y no conocen ningún proveedor por nombre. Google, GitHub y LinkedIn se registran solos cuando carga `tenshi/oauth`. Un proyecto agrega el suyo **al arrancar, antes de levantar el servidor**, sin editar el framework. Uno de OpenID Connect son pocas líneas, porque `OidcProvider` ya hace el intercambio del código y la revisión del `id_token` firmado:

```ts
import { registerOAuthProvider, OidcProvider } from "@TenshiJS/oauth";

registerOAuthProvider({
    name: "example-id",                                  // 2-30 caracteres: a-z, 0-9, "_" y "-" (el :provider de las rutas)
    kind: "oidc",                                     // texto libre: "oidc", "oauth2"...
    label: "Example ID",                                 // cómo lo escriben los correos (por defecto: el nombre con mayúscula)
    issuers: ["https://id.provider.example"],
    authorizationUrl: "https://id.provider.example/authorize",
    tokenUrl: "https://id.provider.example/token",
    jwksUrl: "https://id.provider.example/jwks",
    scopes: ["openid", "email", "profile"],
    create: (settings, dependencies) => new OidcProvider(settings, dependencies.keys, dependencies.fetchImpl),
    // opcional: qué correos pueden vincular o crear cuentas (por defecto: el "emailVerified" del adaptador)
    // trustsEmail: profile => profile.email !== null,
});
```

Después se enciende como cualquier otro: `OAUTH.PROVIDERS.EXAMPLE_ID` (el nombre en mayúsculas, el `-` escrito `_`) con `ENABLED`, y las variables de entorno `TENSHI_OAUTH_EXAMPLE_ID_CLIENT_ID`, `TENSHI_OAUTH_EXAMPLE_ID_CLIENT_SECRET` y `TENSHI_OAUTH_EXAMPLE_ID_REDIRECT_URI`. Entonces responde `/auth/oauth/example-id/start` y el resto, y aparece en `oauth_providers` de `GET /app/capabilities`. Un proveedor que no es OpenID Connect (como GitHub) implementa `IOAuthProvider` (`authorizationUrl` y `exchangeCode`, que responde un `OAuthProfile`).

El registro rechaza un nombre que no es válido, uno **reservado** (los segmentos de las rutas: `identities`, `exchange`, `link`, `start`, `callback`, `confirm`, `unlink`) y un nombre registrado dos veces, con un error que dice qué cambiar. En producción, `StartupGuard` también rechaza un proveedor que está `ENABLED` en la configuración pero nunca se registró (un error de escritura, o `registerOAuthProvider` llamado demasiado tarde).

### La política de contraseñas

Las reglas de una contraseña son `AUTH.PASSWORD_POLICY` en la configuración (cada clave está en [Configuración](../CONFIGURATION.md)), no una regex: una regex no puede decir **cuál** regla falló, revisar una lista de contraseñas prohibidas ni mirar el nombre de la persona. El correo, la descripción y el idioma siguen con su regex en `regex.json`.

| Código de regla | Falla cuando |
|-----------------|--------------|
| `too_short`, `too_long` | menos de `MIN_LENGTH` o más de `MAX_LENGTH` caracteres (se cuentan como caracteres de cualquier alfabeto, no unidades UTF-16) |
| `missing_lowercase`, `missing_uppercase`, `missing_digit` | falta una minúscula, una mayúscula o un dígito (de cualquier alfabeto) y el `REQUIRE_*` correspondiente está encendido |
| `missing_symbol` | falta un símbolo y `REQUIRE_SYMBOL` está encendido. Un símbolo es todo lo que no sea letra, marca, dígito ni espacio (`- _ . + = ~ ? ¡ €`). Un acento separado de su letra es una marca, no un símbolo. El espacio se permite pero no es un símbolo |
| `contains_personal_info` | con `BLOCK_PERSONAL_INFO` encendido: contiene, sin importar mayúsculas, la parte del correo antes de la `@` o una parte del nombre o del apellido, siempre que esa parte tenga 4 caracteres o más |
| `common_password` | está en la lista de contraseñas prohibidas (abajo) |
| `custom_rule` | no cumple la `PASSWORD_REQUIRED_REGEX` que un proyecto de 1.x o 2.0 cambió en su propio `regex.json` (se conserva como una regla más; `config check` avisa que el lugar ahora es `AUTH.PASSWORD_POLICY`) |

**Dónde se aplica:** registro, restablecer la contraseña, y crear o editar un usuario cuando el cuerpo trae contraseña. `npm run setup`, `config check` y el arranque en producción revisan con ella la contraseña de `SUPER_ADMIN` (con el correo y el nombre del administrador). **El login no la aplica**: una cuenta antigua debe poder entrar.

**Qué responde una contraseña rechazada.** `400` con el sobre habitual, con el texto de las reglas fallidas y sus códigos en `data`, en el orden de la tabla, para que un formulario marque cada regla de su lista:

```json
{
  "status": "Incorrect Regex Validation",
  "data": { "field": "password", "rules": ["too_short", "missing_symbol"] },
  "info": "The password needs at least 8 characters. The password needs a symbol (anything that is not a letter, a number or a space)"
}
```

**`GET /auth/password-policy`** responde las reglas para el formulario. Es pública (la API key, sin JWT) y nunca trae la lista:

```json
{ "min_length": 8, "max_length": 128, "require_lowercase": true, "require_uppercase": true, "require_digit": true,
  "require_symbol": true, "blocks_personal_info": true, "blocks_common_passwords": false }
```

`blocks_common_passwords` es `true` cuando hay un archivo o una lista registrada. El `pattern` de OpenAPI de un campo de contraseña sale de esta política (largo y tipos de carácter, flag `u`); el nombre de la persona y la lista no caben en un patrón, así que el formulario consulta este endpoint.

**La lista de contraseñas prohibidas.** Tenshi **no trae ninguna lista**: solo el mecanismo, y cada proyecto elige la suya.

- `AUTH.PASSWORD_POLICY.BLOCKLIST_FILE`: un archivo de texto, una contraseña por línea, `#` inicia un comentario, hasta 20 MB. Se lee una vez y de nuevo cuando la configuración se recarga. Una contraseña se compara en minúsculas, tal cual y también sin los dígitos y símbolos del final, así que `Password123!` cae si `password` está en la lista. La lista nunca se escribe en un log. Si el archivo no existe o no se puede leer, `config check` falla y el arranque en producción no corre.
- Una lista del proyecto: registra un objeto con `isBlocked(password): Promise<boolean>` en la composición de tu aplicación (en `src/`), por ejemplo uno que consulte un servicio de contraseñas filtradas. El núcleo nunca llama a la red por sí mismo. Si tu objeto lanza un error, se registra en el log y esa contraseña no se rechaza (un servicio caído no debe detener todos los registros).

```ts
import { registerPasswordBlocklist } from "tenshi/security/PasswordBlocklist";
import { createHash } from "crypto";

// API "range" de Have I Been Pwned (k-anonymity: de tu servidor solo salen los 5 primeros caracteres del SHA-1).
registerPasswordBlocklist({
    async isBlocked(password) {
        const sha1 = createHash("sha1").update(password).digest("hex").toUpperCase();
        const answer = await fetch(`https://api.pwnedpasswords.com/range/${sha1.slice(0, 5)}`, { headers: { "Add-Padding": "true" } });
        if (!answer.ok) throw new Error("the range service did not answer");
        return (await answer.text()).split("\n").some(line => line.startsWith(sha1.slice(5)) && Number(line.split(":")[1]) > 0);
    },
});
```

Listas que un proyecto puede elegir (revisa la licencia y los términos de cada una antes de usarla; ninguna viene en Tenshi):

| Opción | Licencia o términos |
|--------|---------------------|
| [SecLists](https://github.com/danielmiessler/SecLists) (`Passwords/Common-Credentials`) | MIT |
| El «top 100k» de contraseñas más usadas del NCSC | publicado por el NCSC del Reino Unido; lee sus términos |
| El servicio «range» de HIBP (arriba) | API gratuita, con sus propios términos de uso |

**Qué dice NIST** (SP 800-63B): el largo importa más que las reglas de composición, así que prefiere un `MIN_LENGTH` mayor y considera apagar las reglas `REQUIRE_*`; al menos 8 caracteres cuando la cuenta tiene un segundo factor y 15 cuando no lo tiene; no obligues a cambios periódicos; revisa las contraseñas nuevas contra una lista de contraseñas comunes o filtradas. `config check --production` avisa cuando `MIN_LENGTH` es menor que 12.

### Tu propia cuenta: `/me/profile` y `/me/password`

`/user/*` administra otras cuentas y pide los permisos `user.*`. Un cliente necesita otra cosa: editar **su propio** perfil y cambiar **su propia** contraseña. Esas rutas piden solo un JWT (ningún permiso) y siempre trabajan sobre el usuario del token: un `id` en el cuerpo o en la URL se ignora.

`PUT /user/edit` es la ruta de quien administra cuentas. Sobre tu **propia** cuenta ignora `email` y `password`, como ya ignoraba el rol y el estado: una sesión que alguien dejó abierta en una computadora compartida no debe bastar para quedarse con la cuenta. Usa `POST /me/email` y `POST /me/password`, que piden la contraseña actual.

| Ruta | Cuerpo | Respuesta (`data`) |
|---|---|---|
| `GET /me/profile` | ninguno | `{ id, first_name, last_name, full_name, email, user_name, phone_number, language, profile_picture_url, role, account_status, email_status, news_emails, pending_email }` |
| `PUT /me/profile` | cualquiera de `first_name`, `last_name`, `phone_number`, `language`, `profile_picture_url`, `news_emails` (true o false) | el mismo perfil, después del cambio |
| `POST /me/password` | `{ "current_password": "...", "new_password": "..." }` | `null`, con el mensaje «Your password was changed. Your other sessions were closed» |
| `POST /me/email` | `{ "new_email": "...", "current_password": "..." }` | `{ "pending_email": "..." }`; el correo cambia cuando se abre el enlace de la dirección nueva |
| `GET /me/email/confirm/:token` | ninguno (público: el token es la prueba) | `null`, con «Your email was changed...» |
| `DELETE /me/email` | ninguno | `{ "pending_email": null }`: cancela el cambio pendiente |

`PUT /me/profile`:

- Lee **solo** esos cinco campos. El email, el rol, el estado, el 2FA y todo lo demás de seguridad se ignoran si vienen en el cuerpo (una prueba los envía y comprueba que nada cambió).
- Los textos se recortan; `first_name`, `last_name` y `language` no pueden quedar vacíos (el idioma sigue la misma `LANGUAGE_MAX_LENGHT_REGEX` que crear un usuario); un texto vacío o `null` borra `phone_number` y `profile_picture_url`. La foto es una URL `http(s)` o una ruta de tu servidor, nunca `javascript:` ni `data:`.
- Un campo que no es válido responde 400 con `data: { "field": "language" }` y no se guarda nada. Un cuerpo sin ninguno de los cinco campos responde 400.
- Publica `user.profile_updated` (auditado, con los **nombres** de los campos, nunca sus valores).

`POST /me/password`:

1. Primero se verifica la contraseña actual. Una incorrecta responde **400** (nunca 401: el usuario ya inició sesión, y un front end que cierra sesión con un 401 cerraría la de quien solo se equivocó al escribir) con el mismo texto siempre, y cuenta para el bloqueo de la cuenta igual que una contraseña mala del login (`SERVER.FAIL_LOGIN_MAX_NUMBER`). Mientras la cuenta está bloqueada responde 429, con `Retry-After` cuando se abre sola.
2. La nueva sigue la [política de contraseñas](#la-política-de-contraseñas) con el email y el nombre del usuario (400 con `data: { "field": "password", "rules": [...] }`, igual que el registro), y no puede ser la actual (400).
3. Se guarda el hash, los contadores de intentos fallidos vuelven a cero y un enlace de «olvidé mi contraseña» enviado antes deja de funcionar.
4. **Todas las demás sesiones del usuario terminan** (sus tokens de acceso y de refresco se detienen al instante, en todos los procesos); la sesión de esta petición sigue, con los mismos tokens.
5. Se publica el evento `user.password_changed` (`via: "change"`, evento de seguridad) y un email (plantilla `passwordChanged`, en el idioma del usuario) avisa al dueño. El mismo correo sale cuando la contraseña se define con el enlace de «olvidé mi contraseña» y cuando un admin la cambia con `PUT /user/edit`. Si usas otro canal, suscríbete a ese evento.

Una cuenta de inicio de sesión social que nunca tuvo contraseña no puede probar una actual: pone su primera contraseña con el flujo de olvidé mi contraseña.

`PUT /me/profile` también recibe `news_emails` (`true` o `false`): si el usuario recibe los correos de novedades (ver [Notificaciones y correo](notifications-and-email.md#estado-de-entrega-novedades-y-baja)). `false` deja `email_status` en `unsubscribed`, `true` en `ok`; con `EMAIL.NEWSLETTER` encendido, el consentimiento de las novedades va con él. En una dirección que rebotó o marcó un correo como spam, `true` responde 409 `data: { "reason": "email_undeliverable" }`.

**Todo rechazo que una pantalla deba distinguir lleva `data.reason`**, un código estable (el texto puede cambiar o traducirse, el código no). `POST /me/password` responde `current_password_wrong` y `same_as_current` (400) y `account_locked` (429). Un error de regla nuevo de tu proyecto debe hacer lo mismo: `{ status, key, reason }` en su `RuleTable` (ver `answerRuleError`).

### Un login claro que no abre la puerta a la enumeración

`POST /auth/login` responde **401 con el mismo texto** (`Incorrect email, user name or password`) para una contraseña incorrecta y para una cuenta que no existe (y tarda lo mismo). **Solo cuando la contraseña es correcta** dice por qué la cuenta no puede entrar (OWASP: la razón es segura para quien ya demostró que es el dueño):

| Estado | `data` | Cuándo |
|---|---|---|
| 403 | `{ "reason": "account_not_confirmed" }` | el correo aún no se confirmó: usa `POST /auth/resend_confirmation` |
| 403 | `{ "reason": "account_suspended" }` | la cuenta está suspendida |
| 401 | `{ "reason": "account_locked" }` y `Retry-After` | demasiados intentos fallidos (`SERVER.FAIL_LOGIN_MAX_NUMBER`). Una contraseña **incorrecta** en una cuenta bloqueada recibe el 401 genérico y no cuenta como otro fallo |
| 409 | `{ "reason": "too_many_sessions" }` | `AUTH.SESSIONS.ON_LIMIT` es `refuse_new` y el usuario ya tiene `MAX_PER_USER` sesiones |

`POST /auth/resend_confirmation { "email": "ana@example.com" }` (público) **responde siempre el mismo 200** («Si la cuenta existe y aún no está confirmada, se envió un nuevo correo de confirmación»), exista la cuenta, esté confirmada o no. Envía un enlace nuevo solo a una cuenta que sigue `pending` (el enlace nuevo reemplaza a los viejos). Tiene límite por correo (pasado `AUTH.RESEND_CONFIRMATION.MAX_PER_EMAIL` no se envía nada, con el mismo 200) y por IP del cliente (pasado `MAX_PER_IP`: 429 `data: { "reason": "rate_limited" }` con `Retry-After`).

`AUTH.REQUIRE_EMAIL_CONFIRMATION` (por defecto `true`): con `false` una cuenta nueva queda activa al instante, sin enlace ni correo (para proyectos que no quieren la confirmación; `config check --production` avisa). `AUTH.REGISTRATION_ENABLED` (por defecto `true`): con `false`, `POST /auth/register` responde 403 `data: { "reason": "registration_disabled" }`.

### La política de sesiones (`AUTH.SESSIONS`)

`MAX_PER_USER` es cuántas sesiones puede tener abiertas a la vez un usuario: `0` (por defecto) sin límite, `1` una sola (un login cierra las demás), `N` como máximo N. `ON_LIMIT` dice qué hace un login en el límite: `close_oldest` (por defecto) cierra las sesiones más viejas (motivo `session_limit`; sus tokens dejan de servir al instante en todos los procesos; un evento de seguridad `session.revoked` por cada una) o `refuse_new` (409 `too_many_sessions`; las sesiones abiertas se quedan). Vale para toda forma de entrar (contraseña, login social, segundo paso de 2FA). `GET /me/context` trae `sessions: { max_per_user, on_limit }` para que la pantalla de sesiones lo explique. Dos logins en el mismo instante pueden pasar ambos la revisión; el siguiente login cierra el sobrante.

### Cambio de correo (`POST /me/email`)

1. `POST /me/email { "new_email", "current_password" }`. La contraseña actual prueba quién pide (una incorrecta es el mismo 400 `current_password_wrong` y cuenta para el bloqueo). La dirección nueva debe ser un correo válido (400 `data: { "field": "new_email", "reason": "invalid_email" }`), distinta de la actual (400 `same_as_current_email`) y no estar en uso (409 `email_in_use`: el usuario ya inició sesión y probó la contraseña, así que no es un canal de enumeración).
2. El correo **todavía no cambia**. La dirección espera en `pending_email` (`GET /me/profile` la muestra) con el SHA-256 de un token de un solo uso (nunca el token) que vence a los `AUTH.EMAIL_CHANGE_TTL_MINUTES` (60). La dirección **nueva** recibe el enlace; la **vieja**, un aviso con la dirección nueva. Una segunda solicitud reemplaza la primera.
3. `GET /me/email/confirm/:token` (el enlace; público, sin JWT ni API key): revisa el hash y el vencimiento, revisa de nuevo que nadie tomó la dirección (409 `email_in_use`, y el cambio se descarta), cambia el correo, borra los enlaces viejos de reinicio y activación, **cierra todas las sesiones** (el enlace no tiene sesión que conservar: vuelve a entrar con el correo nuevo, motivo `email_changed`), avisa a la dirección vieja y escribe el evento de seguridad `user.email_changed` (`user.email_change_requested` en el paso 1). Un enlace equivocado, usado o vencido responde 401 `data: { "reason": "link_invalid" }`. El botón del correo lleva al front (`EMAIL.LINKS.CONFIRM_EMAIL`, por defecto `/confirm-email/{token}`); esa página llama esta ruta, que responde JSON.
4. `DELETE /me/email` (JWT, sin permiso) cancela el cambio pendiente: borra la dirección, el token y el vencimiento y responde `{ "pending_email": null }` (el mismo 200 cuando no había nada pendiente). El enlace que se envió deja de funcionar.

**Cuando un admin cambia el correo o la contraseña de alguien** (`PUT /user/edit?id=`), esa persona recibe los mismos correos (`emailChangedEmail`, `passwordChangedEmail`) en la dirección que la cuenta tenía **antes**. La vieja es la que seguro es suya: un cambio equivocado o malintencionado apuntaría a la nueva. Nadie puede apagar estos correos; la razón está en [qué avisos manda tu SaaS](notifications-and-email.md#qué-avisos-manda-tu-saas).

### Qué ofrece el backend: `GET /app/capabilities`

Público (la API key, sin JWT) y guardado 5 segundos, para que un front end muestre antes del login solo lo que funciona:

```json
{ "registration": true, "require_email_confirmation": true, "password_recovery": true, "two_factor": true,
  "oauth_providers": ["github", "google"], "tenancy": "single", "timezone": "America/Costa_Rica",
  "sessions": { "max_per_user": 0, "on_limit": "close_oldest" }, "news_emails": true, "newsletter": false, "languages": ["en", "es", "pt-BR", "zh-CN", "ja"] }
```

`password_recovery` es `true` cuando el proveedor de correo envía (o guarda, `outbox`) correos; `two_factor` cuando `TWO_FACTOR.ENCRYPTION_KEY` tiene valor; `oauth_providers` lista solo los proveedores activos y configurados; `timezone` es el reloj de las fechas que leen las personas (`PLANS.TIMEZONE`), también sin billing; `news_emails` cuando el módulo `email` está activo; `newsletter` cuando el registro tiene que mostrar la casilla de las novedades (`EMAIL.NEWSLETTER.ENABLED`); `languages` son los idiomas de los correos. Nunca trae un secreto, una dirección del servidor ni datos de un usuario.
### Registro con un plan y con los términos

`POST /auth/register` acepta tres campos opcionales más:

```json
{ "first_name": "Example", "last_name": "Owner", "email": "owner@example.com", "password": "Valid#Pass1",
  "consents": [{ "type": "terms", "version": "2026-01" }, { "type": "privacy", "version": "2026-01" }],
  "plan_intent": { "plan_code": "pro", "price_id": 12 }, "news_emails": true }
```

- **`consents`**: cuando `PRIVACY.REQUIRED_CONSENTS` no está vacío, cada `type` requerido debe venir con exactamente la `version` actual. Si no: `400` con `data: { "reason": "consents_required", "missing": [{ "type": "terms", "version": "2026-01" }] }` y **no se crea nada**. `GET /app/capabilities` trae `required_consents` para que el formulario sepa qué pedir antes del primer intento.
- **`plan_intent`**: el plan que el visitante eligió en la página de precios (y, en un precio por asiento, cuántos asientos: `quantity`, opcional). Se guarda para la cuenta **después** de confirmar el registro y nunca lo hace fallar: un plan desconocido, archivado o privado, un precio que no es de ese plan o está archivado, o asientos en un precio que no es por asiento, se ignora (y se registra en el log). El front lo lee de `GET /me/context` después del login y manda a la persona a pagar. Ver [Facturación](billing.md).
- **`news_emails`**: la respuesta de la casilla «Quiero recibir novedades y ofertas por correo», solo con `EMAIL.NEWSLETTER.ENABLED` (`newsletter` de `GET /app/capabilities` dice si hay que mostrarla). `true` guarda el sí con su versión y su fecha, `false` deja la cuenta sin novedades, y sin el campo la web pregunta una vez más adelante. Otro valor es un `400` con `data: { "field": "news_emails" }`. Ver [El boletín](notifications-and-email.md#33-el-boletín-novedades-solo-para-quien-dice-que-sí).

Todo esto es práctica habitual de los SaaS: guardar qué versión de los términos aceptó la persona, en el momento en que la aceptó, y recordar el plan a lo largo del registro son **estándar de la industria**. Ver [Privacidad](privacy.md) para los consentimientos y qué hacer cuando un texto cambia.

## 3. Cómo funciona por dentro

**Las capas.** Una petición va `route -> RequestHandlerBuilder -> controller -> service -> repository` ([ciclo de vida de una petición](../core/request-lifecycle.md)). Las rutas están en `tenshi/builtin/auth/routers/` (`AuthRoutes`, `OAuthRoutes`, `SessionRoutes`), los controladores en `controllers/` (solo leen la petición y responden), las reglas de las rutas de la cuenta en `services/AuthService.ts` (un rechazo es un `AuthRuleError`, que responde `AUTH_RULES` de `utils/AuthErrorRules.ts`) y la lógica de un inicio de sesión en `services/SessionService.ts`.

**Registro** (`POST /auth/register`):
1. La ruta construye su manejador con las reglas de regex y los campos obligatorios, y luego llama a `AuthController.register`, que llama a `AuthService.checkRegistration` y `AuthService.saveRegistration`.
2. El cuerpo se lee en un `User` mediante `UserDTO`. Solo se copian los campos permitidos, así que `account_status: "active"` o `role_code` en el cuerpo no cambian nada (sin asignación masiva, «mass assignment»). El rol es el rol por defecto de la base de datos (`ROLES.CLIENT_ROLE`).
3. La contraseña se cifra con bcrypt (costo 10). El usuario y los consentimientos se guardan **en una sola transacción**.
4. Se envía un correo con un enlace firmado (`JWT.REGISTER_TOKEN`, 1 día). El evento `user.registered` sale después de confirmar (commit).

**Inicio de sesión** (`POST /auth/login`), el corazón del módulo:

```mermaid
flowchart TD
    A[POST /auth/login] --> B{¿cuenta bloqueada?}
    B -- sí --> L[401 cuenta bloqueada, encabezado Retry-After]
    B -- no --> C{¿contraseña correcta y cuenta activa?}
    C -- no --> F[cuenta un fallo, 401 con el mismo texto]
    C -- sí --> D{¿2FA activado, o exigido por el rol?}
    D -- sí --> E[desafío: two_factor_required]
    D -- no --> G[issueSession: abre la fila de user_sessions, firma los dos JWT]
    G --> H[evento user.logged_in, auditoría]
```

- `AccountLock` cuenta las contraseñas incorrectas. Después de `SERVER.FAIL_LOGIN_MAX_NUMBER` (3 en el archivo de ejemplo) la cuenta se bloquea `SERVER.FAIL_LOGIN_LOCK_MINUTES` (15) minutos. Un código de 2FA incorrecto cuenta igual.
- `SessionService.continueLogin` es la **única salida** de todo inicio de sesión: contraseña, inicio de sesión social y el segundo paso de 2FA terminan en `issueSession`. Así la fila de la sesión, el claim `sid` y el evento de auditoría se escriben en un solo lugar.
- `issueSession` reinicia el contador de fallos, guarda `last_login_at`, abre la fila en `user_sessions` y firma los dos tokens (HS256) con el `sid`.

**Tokens y revocación.** Toda petición con un JWT pasa por `Validations.validateRequireJWT`: revisa la firma, la expiración y que la sesión no se haya cerrado. Cerrar significa escribir en la base de datos (`JWT.REVOCATION_STORE = "database"`, el valor por defecto), así que funciona con varios procesos y sobrevive a un reinicio. Cerrar sesión, «cerrar todas» (`POST /auth/logout_all`), una sesión cerrada, un restablecimiento de contraseña y un cambio de rol terminan sesiones y mueven un **sello de versión** en la tabla `tenshi_cache_versions`; cada proceso lee el sello en cada petición autenticada y olvida lo que tenía en caché ([ADR 0015](../adr/0015-cross-process-invalidation-stamps.md)). Por eso un token cerrado deja de funcionar al instante en todo el clúster, no cuando expira la caché.

**Refresco.** `POST /auth/refresh_token` revisa la firma del token de refresco **y** que su sesión siga abierta en la base de datos (nunca desde la caché), escribe la última actividad y devuelve un nuevo token de acceso. El viejo `GET /refresh_token/:token` todavía funciona para clientes antiguos pero responde `Deprecation: true`: un token en una URL termina en los registros de acceso.

**Recuperación de contraseña.** `POST /forgot_password` envía un enlace por correo, `GET /verify_forgot_password/:token` lo revisa y `POST /reset_password/:token` define la nueva contraseña, termina todas las sesiones y le avisa a la persona por correo que la contraseña cambió: esto lo puede hacer cualquiera que abra un buzón, así que su dueño se entera. `POST /auth/recover_user` desbloquea una cuenta bloqueada por demasiados fallos. Nunca abre una cuenta que un admin suspendió, ni una cerrada: la respuesta es la misma, para que nadie sepa que la cuenta está suspendida, pero no sale ningún correo y un enlace de antes deja de servir.

**Inicio de sesión social** (`OAuthLoginService` + `tenshi/oauth/`):
1. `start` crea un **ticket de estado** en `auth_tickets` (una tabla de valores de vida corta y un solo uso) con un `nonce` aleatorio y un verificador PKCE. Solo se guarda el SHA-256 del valor.
2. `callback` consume el estado (una vez), envía el `code` más el verificador PKCE y el client secret al proveedor, y verifica el `id_token`: firma contra el JWKS del proveedor (en caché), emisor, audiencia, expiración y nonce.
3. Busca al usuario: una identidad ya vinculada; si no, un usuario con el mismo correo **solo si el proveedor dice que el correo está verificado**; si no, una cuenta nueva con `OAUTH.DEFAULT_ROLE` (solo si `OAUTH.ALLOW_SIGNUP`).
4. Emite un ticket `oauth_exchange` de un solo uso (`OAUTH.EXCHANGE_CODE_TTL_SECONDS`, 60 s; con el SHA-256 del `client_state` del inicio de sesión) y redirige al front end. `exchange` lo consume, comprueba el `client_state` y llama a `continueLogin`, así que una persona con 2FA recibe el mismo desafío que con una contraseña.
5. El callback de una **vinculación** no vincula: emite un ticket `oauth_link` de un solo uso que guarda a la persona del proveedor y al usuario que lo pidió, y `POST /auth/oauth/link/confirm` la vincula solo para ese usuario (ver arriba). Qué proveedores existen es trabajo de `OAuthProviderRegistry`; el servicio nunca nombra uno.

**Configuración.** Los valores por defecto y la lista completa están en [la referencia de configuración](../CONFIGURATION.md); las claves de esta guía:

| Clave | Valor por defecto | Qué hace |
|-----|---------|--------------|
| `JWT.MAIN_TOKEN.EXPIRE` / `JWT.REFRESH_TOKEN.EXPIRE` | `1h` / `1d` | Duración de los dos tokens. |
| `JWT.REVOCATION_STORE` | `database` | `memory` solo para un proceso. |
| `SERVER.FAIL_LOGIN_MAX_NUMBER` / `SERVER.FAIL_LOGIN_LOCK_MINUTES` | `3` / `15` en el archivo de ejemplo | Bloqueo de la cuenta. |
| `SESSIONS.RETENTION_DAYS` | `180` | Las sesiones viejas se purgan con un job diario (`0` las conserva). |
| `SESSIONS.ACTIVITY_WRITE_SECONDS` | `300` | La última actividad se escribe como máximo con esta frecuencia. |
| `MODULES.oauth` y `OAUTH.PROVIDERS.<NAME>.*` | apagado | Inicio de sesión social; los cambios se aplican sin reiniciar. |

**Rutas y permisos.** `/auth/*`, `/forgot_password` y el inicio, el callback y el intercambio de OAuth son públicos (sin JWT, la API key es obligatoria salvo en `start` y `callback`). `/me/sessions` solo necesita un JWT. Las rutas de administración `GET /users/:id/sessions`, `DELETE /users/:id/sessions[/:sessionId]` y `GET /reports/logins` necesitan los permisos `session.read`, `session.revoke` y `session.report`, y solo puedes cerrar las sesiones de usuarios **de un nivel inferior al tuyo** ([guía de roles](roles-and-permissions.md)). El módulo `users` agrega `/user/get`, `/get_all`, `/add`, `/edit`, `/delete` con los permisos `USER`.

**Rotación del refresh token (2.1).** `JWT.REFRESH_TOKEN.ROTATE` viene **encendido por defecto** (la recomendación de OWASP para los refresh tokens: un token robado deja de servir en cuanto su dueño real refresca). Cada `POST /auth/refresh_token` responde un `refresh_token` **nuevo** y el anterior deja de servir, así que **el cliente debe guardar el `refresh_token` nuevo de cada respuesta** y usarlo la próxima vez:

```json
{ "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "access_token": "<access-token>", "refresh_token": "<new-refresh-token>" } }
```

La sesión guarda solo el SHA-256 del refresh token que tiene (`user_sessions.refresh_token_hash`), nunca el token. Usar de nuevo un token viejo significa que alguien guardó una copia: se **cierra la sesión completa** (`end_reason: refresh_token_reused`, un evento de seguridad `session.revoked`) y la respuesta es `401`. Dos instancias de una web pueden refrescar el mismo token en el mismo instante, así que durante `JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS` (10 por defecto, máximo 60, `0` = estricto) el token recién reemplazado responde **el mismo sucesor** otra vez (con un access token nuevo); el sucesor se guarda cifrado durante esa ventana, nunca como texto, y pasada la ventana un reuso cierra la sesión. La sesión además se desliza: cada rotación mueve su fin a `JWT.REFRESH_TOKEN.EXPIRE` desde ahora. `config check` avisa cuando `ROTATE` está apagado. Apágalo solo mientras actualizas una app que viene de 1.x y no guarda el token nuevo ([UPGRADING](../UPGRADING.md), sección 8).

### Varias copias de la web o del backend

Dos pestañas, dos copias de la web detrás de un balanceador o dos máquinas del backend pueden mandar el **mismo** refresh token en el mismo instante. Para esto **no** hace falta Redis (ni memoria compartida):

- el estado vive en la base de datos, en la fila de la sesión (`user_sessions`: el hash del token que tiene, el del anterior y, durante `JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS`, el sucesor guardado cifrado). Todas las máquinas leen la misma fila y la rotación se decide con un update de esa fila, así que solo una petición rota y las demás reciben el mismo sucesor;
- dentro del plazo (10 segundos por defecto, máximo 60) las dos peticiones responden `200` con el **mismo** `refresh_token` y la sesión sigue con él; pasado el plazo, un reuso cierra toda la sesión (`401`, `refresh_token_reused`);
- `REUSE_GRACE_SECONDS=0` lo vuelve estricto (la segunda petición es un reuso).

Es la respuesta estándar de la industria: Auth0 la llama *Rotation Overlap Period* (`leeway` en su API, «para evitar problemas de concurrencia»; dentro del plazo solo se puede reusar el token anterior; página [Configure Refresh Token Rotation](https://auth0.com/docs/secure/tokens/refresh-tokens/configure-refresh-token-rotation), leída el 8-dic-2026) y Okta la llama *Grace period for token rotation* (de 0 a 60 segundos, 30 por defecto; el token anterior sigue válido ese tiempo; página [Refresh access tokens and rotate refresh tokens](https://developer.okta.com/docs/guides/refresh-tokens/main/), leída el 8-dic-2026). Pruebas: `test/e2e/RefreshRotation.e2e.test.ts` (dos refrescos con `Promise.all`: mismo sucesor y la sesión sigue; pasado el plazo el reuso cierra la sesión) y `test/integration/RefreshRotation.test.ts`.

**Una sesión sin hash no sirve.** Cada inicio de sesión escribe el hash de su refresh token. Una sesión que no lo tiene (la columna acepta `null`, pero nada la escribe así) no puede decir cuál token es el correcto: su refresco responde `401`, la sesión se cierra (la fila queda, cerrar es actualizar) y la persona vuelve a iniciar sesión.

**La ruta de 1.x.** `GET /refresh_token/{refreshToken}` pone el token en la URL, donde los logs de acceso lo guardan, así que viene **apagada por defecto** y responde `404`. Enciende `AUTH.LEGACY_GET_REFRESH` solo mientras pasas tus apps de 1.x a `POST /auth/refresh_token`: entonces funciona y responde `Deprecation: true` y un `Link` a la ruta nueva. `config check --production` avisa mientras esté encendida. Desaparece en 3.0.

**Una respuesta para una web.** `GET /me/context` (cualquier usuario con sesión) devuelve el usuario, el rol y su nivel, la organización activa, los permisos con su alcance, las claves `ui.*`, los módulos encendidos, el modo de tenancy y el idioma y el tema: el menú y los guardas de una web salen de una sola llamada. Lee la caché de permisos.

**Varias API keys.** `SERVER.API_KEYS` lista `{ id, name, hash, enabled }` (el SHA-256 de cada llave): una llave para la web y una para cada app móvil, así una llave filtrada se apaga sola. `npm run tenshi apikey create -- --name="Web"` imprime la llave **una sola vez** en tu terminal y guarda solo su hash; `apikey revoke <id>` apaga una. `SERVER.SECRET_API_KEY` sigue funcionando como una llave más. Las llaves se comparan en tiempo constante, y los logs y la auditoría guardan el **id** de la llave (`api_key_id`), nunca su valor.

## 4. Por qué se hizo así

- **Una sola salida para todo inicio de sesión.** La contraseña, OAuth y 2FA podrían haber creado tokens cada uno por su lado. Tres copias se irían desalineando, y una olvidaría la sesión o la auditoría. Un único `issueSession` hace que «todo inicio de sesión abre una sesión» sea cierto por construcción. Costo: el código de 2FA y OAuth depende de `SessionService`.
- **Sesiones en la base de datos, con el id dentro del token.** Un JWT solo no se puede retirar antes de que expire. El claim `sid` permite que el servidor diga «esta sesión está cerrada». La alternativa descartada era un token de acceso de vida corta sin tabla de sesiones: más simple, pero sin «cerrar ese dispositivo» y sin reporte de inicios de sesión. Costo aceptado: **una lectura extra por clave primaria en cada petición autenticada** (los sellos).
- **Sellos entre procesos en lugar de un broker.** Un broker de mensajes (Redis pub/sub) sería más rápido pero es una cosa más que ejecutar. Una tabla de dos filas funciona con PM2 y sin dependencias nuevas ([ADR 0015](../adr/0015-cross-process-invalidation-stamps.md)).
- **Los tokens nunca viajan en una URL en el inicio de sesión social.** Un `?access_token=` en una redirección queda en el historial del navegador y en los registros del servidor. Un código de un solo uso que muere en 60 segundos es seguro aunque se filtre. Costo: una petición más desde el front end.
- **El rol es parte de la cuenta, no de la petición.** El registro no puede elegir un rol; mira el [ADR 0002](../adr/0002-one-role-per-user.md). Los módulos `auth` y `users` son del núcleo (siempre activos); `oauth` es opcional, declarado con `defineModule` como todos los módulos ([ADR 0008](../adr/0008-modules-as-single-source-of-truth.md)).

## 5. Qué protege

- **Sin enumeración de usuarios.** Un correo desconocido, una contraseña incorrecta y una cuenta pendiente responden todos `401 "Incorrect email, user name or password"`. Un atacante no puede saber qué correos existen.
- **Fuerza bruta.** Bloqueo después de fallos repetidos (los códigos de 2FA incorrectos también cuentan), más límites de peticiones («rate limit») en las rutas de 2FA y OAuth.
- **Asignación masiva (mass assignment).** El DTO copia solo los campos permitidos; la cuenta no puede activarse sola ni elegir un rol.
- **Repetición y robo.** Las sesiones revocadas se detienen al instante; el token de refresco debe pertenecer a una sesión abierta; los enlaces y códigos (registro, estado de OAuth, código de intercambio) son de un solo uso. `consume()` es un solo `UPDATE ... WHERE used_at IS NULL`, así que dos peticiones al mismo tiempo no pueden ganar las dos ([concurrencia](../core/transactions-and-concurrency.md)).
- **Ataques a OAuth.** `state` (CSRF), `nonce` (repetición de un id_token), PKCE (código robado), y la revisión de firma, emisor y audiencia. Un **correo del proveedor sin verificar** nunca vincula ni crea una cuenta (podría ser de cualquiera). El client secret del proveedor nunca se escribe en los registros.
- **Error común que se evita:** escribir el token en los registros o enviarlo en una URL. Los registros ocultan los secretos (`maskSecretsForLog`), y el token de refresco viaja en el cuerpo.

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|------|----------|
| `test/e2e/AuthAndCrud.e2e.test.ts` | `registers a customer that stays pending until the emailed link (no mass assignment)`, `activates the account once with the emailed link`, `logs in and gets an access token, a refresh token and the screens`, `logout blocks the token with and without the Bearer prefix, and the refresh token sent with it`. |
| `test/e2e/RbacSessions.e2e.test.ts` | `the sessions of a user: listed, one closed alone (its token and refresh stop at once), refresh and logout` y `an administrator lists and closes the sessions of the users below its level`. |
| `test/integration/RbacAndSessions.test.ts` | `a session closed by another process stops its token at once in this one (stamp "sessions")` y `the sessions: open, end one or all, the login report by day...`. |
| `test/e2e/OAuth.e2e.test.ts` | `Google: start -> provider -> callback -> front end code -> exchange -> tokens of a new CUSTOMER`, `the exchange code works once and expires`, `an id_token with another nonce, another signature, issuer or audience`, `an email that is not verified never creates nor links an account`. |
| `test/unit/OAuthProviders.test.ts` | `verifyIdToken: signature (JWKS), iss, aud, exp, nonce` y la prueba de rotación de llaves `reads the JWKS once, and again for an unknown kid only after a while`. |
| `test/support/FakeOAuthServer.ts` | El proveedor falso (firma los `id_token` con una llave creada por la prueba). Léelo para aprender cómo se comporta un proveedor. |

## 7. Para entrevistas

**P:** ¿Por qué tener un token de acceso **y** un token de refresco?
**R:** El token de acceso se envía en cada petición, así que debe durar poco: si se filtra, muere pronto. El token de refresco se envía pocas veces (solo para renovar) y en el cuerpo, y en Tenshi está atado a una fila de sesión, así que el servidor puede rechazarlo.

**P:** Un JWT no guarda estado. ¿Cómo cierra Tenshi la sesión de una persona antes de que el token expire?
**R:** El token lleva `sid`. Cerrar sesión termina esa fila de `user_sessions` y mueve un sello de versión en la base de datos; cada proceso revisa el sello en cada petición autenticada, así que el token se rechaza al instante en todos lados. El precio es una lectura por clave primaria en cada petición.

**P:** ¿Por qué una contraseña incorrecta responde el mismo texto que un correo desconocido?
**R:** Para evitar la enumeración de usuarios. Si las respuestas fueran distintas, un atacante podría probar qué correos tienen cuenta. Lo mismo vale para una cuenta pendiente (todavía sin activar).

**P:** ¿De qué se defiende cada uno de `state`, `nonce` y PKCE en OAuth?
**R:** `state` ata el callback al navegador que lo inició (CSRF). `nonce` ata el `id_token` a ese inicio de sesión (repetición de un token viejo). PKCE ata el `code` de autorización a quien lo pidió, así que un código robado no sirve sin el verificador.

**P:** ¿Por qué no poner los tokens en la URL de redirección después del inicio de sesión social?
**R:** Las URL terminan en el historial, en proxies y en registros. Tenshi redirige con un código de un solo uso que vive 60 segundos y se intercambia con un POST.

## 8. Pruébalo tú

Inicia la app (`npm run dev`, con la base de datos de [Primeros pasos](../GETTING-STARTED.md) en marcha) y luego:

1. El registro necesita un proveedor de correo real (el proveedor `log` no envía nada y nunca escribe el enlace), así que para el ejercicio inicia sesión con el super admin de ejemplo de `tenshi-config.json` (`SUPER_ADMIN.USER_EMAIL` y `SUPER_ADMIN.PASSWORD`, valores solo para desarrollo) con el `curl` del paso 2.
2. Decodifica la parte del medio de `access_token` (pégala en cualquier decodificador base64url) y encuentra `sid`.
3. Llama a `GET /me/sessions` y mira tu sesión con `current: true`.
4. `POST /auth/logout`, y luego llama a `GET /me/sessions` con el mismo token. Debes recibir `401` ("Your session is not valid or has expired").

Para ver el inicio de sesión social sin ninguna cuenta en un proveedor, ejecuta la prueba e2e que levanta el proveedor falso (necesita la base de datos de pruebas de [TESTING.md](../TESTING.md)):

```bash
npx jest test/e2e/OAuth.e2e.test.ts --runInBand
```

Observa `Google: start -> provider -> callback -> front end code -> exchange -> tokens of a new CUSTOMER` en la lista de pruebas que pasan.

---
**Anterior:** [Módulos y el generador](../core/modules-and-generator.md) · **Siguiente:** [Autenticación de dos factores (2FA)](two-factor.md) · **Índice:** [Índice de la documentación](../README.md)
