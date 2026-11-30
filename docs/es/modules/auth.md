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
  -d '{ "first_name": "Ana", "last_name": "Example", "email": "ana@example.com", "password": "Valid#Pass1" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "email": "ana@example.com" },
  "info": "Check your email to activate the account"
}
```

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
| `device`, `user_agent`, `ip_address` | De dónde vino (`device` viene del encabezado `device-info`). |
| `expires_at` | Cuándo muere el token de refresco de esta sesión. |
| `ended_at`, `end_reason` | Se llenan cuando la sesión se cerró (`logout`, `revoked`, `organization_switched`...). |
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
{ "status": { "id": 4, "message": "Unauthorized", "http_code": 401 }, "data": null, "info": "Invalid JWT" }
```

### Inicio de sesión social (OAuth)

Con el módulo `oauth` activo y un proveedor encendido (`OAUTH.PROVIDERS.GOOGLE.ENABLED`, su `CLIENT_ID`, `CLIENT_SECRET` y `REDIRECT_URI`), el front end envía el navegador a Tenshi, y Tenshi lo envía al proveedor. Los tokens nunca viajan en una URL: el front end recibe un **código** de un solo uso y lo intercambia con un POST.

```mermaid
sequenceDiagram
    participant B as Browser (front end)
    participant T as Tenshi
    participant P as Provider (Google...)
    B->>T: GET /auth/oauth/google/start
    T-->>B: 302 to the provider (state, nonce, PKCE challenge)
    B->>P: the person logs in and accepts
    P-->>B: 302 to /auth/oauth/google/callback?code&state
    B->>T: GET /callback
    T->>P: exchange code + PKCE verifier + client secret
    P-->>T: id_token (signed)
    T-->>B: 302 to OAUTH.FRONTEND_REDIRECT_URL?code=ONE-TIME
    B->>T: POST /auth/oauth/exchange { code }
    T-->>B: access_token + refresh_token
```

Los tres pasos de abajo son reales, ejecutados contra un proveedor falso que las pruebas levantan en `127.0.0.1` (nada sale de la máquina). El proveedor Google de Tenshi es el mismo código que habla con Google.

**1. Inicio.** La respuesta es un `302` cuyo `Location` es la página de inicio de sesión del proveedor con estos parámetros de consulta:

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
http://localhost:4200/oauth/callback?code=<exchange-code>&provider=google
```

Si algo falla (un `state` desconocido o ya usado, la persona presionó «cancelar»), la redirección trae `?error=invalid_state&provider=google` en lugar de un código.

**3. Intercambio.**

```bash
curl -X POST http://localhost:3000/auth/oauth/exchange \
  -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "code": "{{exchange_code}}" }'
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

El mismo código por segunda vez da `401`: `"The login code expired or was already used: start the login with the provider again"`. Una persona con sesión iniciada puede vincular otro proveedor con `POST /auth/oauth/:provider/link`, listarlos con `GET /auth/oauth/identities` y desvincular con `DELETE /auth/oauth/:provider`:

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
    A[POST /auth/login] --> B{account locked?}
    B -- yes --> L[401 account locked, header Retry-After]
    B -- no --> C{password right and account active?}
    C -- no --> F[count a failure, 401 same text]
    C -- yes --> D{2FA on, or required by the role?}
    D -- yes --> E[challenge: two_factor_required]
    D -- no --> G[issueSession: open user_sessions row, sign the two JWTs]
    G --> H[event user.logged_in, audit]
```

- `AccountLock` cuenta las contraseñas incorrectas. Después de `SERVER.FAIL_LOGIN_MAX_NUMBER` (3 en el archivo de ejemplo) la cuenta se bloquea `SERVER.FAIL_LOGIN_LOCK_MINUTES` (15) minutos. Un código de 2FA incorrecto cuenta igual.
- `SessionService.continueLogin` es la **única salida** de todo inicio de sesión: contraseña, inicio de sesión social y el segundo paso de 2FA terminan en `issueSession`. Así la fila de la sesión, el claim `sid` y el evento de auditoría se escriben en un solo lugar.
- `issueSession` reinicia el contador de fallos, guarda `last_login_at`, abre la fila en `user_sessions` y firma los dos tokens (HS256) con el `sid`.

**Tokens y revocación.** Toda petición con un JWT pasa por `Validations.validateRequireJWT`: revisa la firma, la expiración y que la sesión no se haya cerrado. Cerrar significa escribir en la base de datos (`JWT.REVOCATION_STORE = "database"`, el valor por defecto), así que funciona con varios procesos y sobrevive a un reinicio. Cerrar sesión, «cerrar todas» (`POST /auth/logout_all`), una sesión cerrada, un restablecimiento de contraseña y un cambio de rol terminan sesiones y mueven un **sello de versión** en la tabla `tenshi_cache_versions`; cada proceso lee el sello en cada petición autenticada y olvida lo que tenía en caché ([ADR 0015](../adr/0015-cross-process-invalidation-stamps.md)). Por eso un token cerrado deja de funcionar al instante en todo el clúster, no cuando expira la caché.

**Refresco.** `POST /auth/refresh_token` revisa la firma del token de refresco **y** que su sesión siga abierta en la base de datos (nunca desde la caché), escribe la última actividad y devuelve un nuevo token de acceso. El viejo `GET /refresh_token/:token` todavía funciona para clientes antiguos pero responde `Deprecation: true`: un token en una URL termina en los registros de acceso.

**Recuperación de contraseña.** `POST /forgot_password` envía un enlace por correo, `GET /verify_forgot_password/:token` lo revisa y `POST /reset_password/:token` define la nueva contraseña y termina todas las sesiones. `POST /auth/recover_user` desbloquea una cuenta bloqueada por demasiados fallos.

**Inicio de sesión social** (`OAuthLoginService` + `tenshi/oauth/`):
1. `start` crea un **ticket de estado** en `auth_tickets` (una tabla de valores de vida corta y un solo uso) con un `nonce` aleatorio y un verificador PKCE. Solo se guarda el SHA-256 del valor.
2. `callback` consume el estado (una vez), envía el `code` más el verificador PKCE y el client secret al proveedor, y verifica el `id_token`: firma contra el JWKS del proveedor (en caché), emisor, audiencia, expiración y nonce.
3. Busca al usuario: una identidad ya vinculada; si no, un usuario con el mismo correo **solo si el proveedor dice que el correo está verificado**; si no, una cuenta nueva con `OAUTH.DEFAULT_ROLE` (solo si `OAUTH.ALLOW_SIGNUP`).
4. Emite un ticket `oauth_exchange` de un solo uso (`OAUTH.EXCHANGE_CODE_TTL_SECONDS`, 60 s) y redirige al front end. `exchange` lo consume y llama a `continueLogin`, así que una persona con 2FA recibe el mismo desafío que con una contraseña.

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
4. `POST /auth/logout`, y luego llama a `GET /me/sessions` con el mismo token. Debes recibir `401 Invalid JWT`.

Para ver el inicio de sesión social sin ninguna cuenta en un proveedor, ejecuta la prueba e2e que levanta el proveedor falso (necesita la base de datos de pruebas de [TESTING.md](../TESTING.md)):

```bash
npx jest test/e2e/OAuth.e2e.test.ts --runInBand
```

Observa `Google: start -> provider -> callback -> front end code -> exchange -> tokens of a new CUSTOMER` en la lista de pruebas que pasan.

---
**Anterior:** [Módulos y el generador](../core/modules-and-generator.md) · **Siguiente:** [Autenticación de dos factores (2FA)](two-factor.md) · **Índice:** [Índice de la documentación](../README.md)
