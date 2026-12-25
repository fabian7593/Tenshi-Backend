# Autenticación de dos factores (2FA)

> **Módulos cubiertos:** `auth`
> **Nivel:** intermedio  ·  **Tiempo de lectura:** 14 min
> English: [original](../../en/modules/two-factor.md)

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

Una contraseña se puede filtrar. La **autenticación de dos factores** pide una segunda prueba: un código de 6 dígitos que muestra una app autenticadora (Google Authenticator, Authy, Microsoft Authenticator...) y que cambia cada 30 segundos. El código es un **TOTP** (contraseña de un solo uso basada en el tiempo): la app y el servidor lo calculan a partir del mismo secreto y del reloj, sin hablar entre ellos.

Vive en el módulo `auth`, junto al login ([guía de auth](auth.md)). Si la persona pierde el teléfono, los **códigos de recuperación** (10 códigos de un solo uso) le permiten entrar.

## 2. Un ejemplo pequeño y completo

La persona ya inició sesión (`{{token}}` es su token de acceso) y activa el 2FA en dos pasos.

**Paso 1. Configuración («setup»).** Tenshi crea un secreto, lo guarda **cifrado** y todavía **apagado**.

```bash
curl -X POST http://localhost:3000/auth/2fa/setup \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "otpauth_uri": "otpauth://totp/Tenshi:ana%40example.com?secret=<base32-secret>&issuer=Tenshi&algorithm=SHA1&digits=6&period=30",
    "secret": "<base32-secret>",
    "issuer": "Tenshi",
    "account": "ana@example.com"
  },
  "info": "Add the otpauth URI to your authenticator app (the front end shows it as a QR code), then confirm with a code"
}
```

| Campo | Significado |
|-------|---------|
| `otpauth_uri` | El texto que lleva un código QR. El front end lo dibuja; la app lo lee. |
| `secret` | El mismo secreto en Base32, para quien lo escribe en lugar de escanearlo. Se muestra ahora; nunca más. |
| `issuer` | El nombre que muestra la app (`TWO_FACTOR.ISSUER`, por defecto `COMPANY.NAME`). |

**Paso 2. Confirma** con el primer código de la app. Esto activa el 2FA y entrega los códigos de recuperación **una sola vez**.

```bash
curl -X POST http://localhost:3000/auth/2fa/confirm \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" -d '{ "code": "123456" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "recovery_codes": [
      "AAAA-BBBB-CCCC",
      "DDDD-EEEE-FFFF",
      "...8 more, 10 in total"
    ]
  },
  "info": "Two-factor authentication is on. Keep the recovery codes in a safe place: they are shown only once"
}
```

La respuesta real trae diez códigos aleatorios con la forma `XXXX-XXXX-XXXX`; aquí están acortados a propósito. `GET /auth/2fa/status` ahora responde:

```json
{ "data": { "enabled": true, "required_by_role": false, "recovery_codes_left": 10 }, "info": "Get Entry Successful" }
```

**Paso 3. El próximo login tiene dos pasos.** La contraseña es correcta, pero todavía no hay tokens, solo un **desafío** («challenge»):

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "two_factor_required": true, "challenge": "<challenge>", "expires_in": 300 },
  "info": "Enter the code of your authenticator app: POST /auth/2fa/verify with the challenge and the code"
}
```

El cliente envía el desafío con el código (no necesita JWT, solo la API key):

```bash
curl -X POST http://localhost:3000/auth/2fa/verify \
  -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "challenge": "{{challenge}}", "code": "123456" }'
```

Un código correcto responde el mismo cuerpo que un login normal (`access_token`, `refresh_token`, `screens_access`; `info: "Login Successful"`). Un código incorrecto:

```json
{
  "status": { "id": 4, "message": "Unauthorized", "http_code": 401 },
  "data": null,
  "info": "Incorrect or expired code: use the current code of your authenticator app or a recovery code"
}
```

**Paso 4. Un código de recuperación.** En el mismo campo `code` puedes enviar un código de recuperación (`AAAA-BBBB-CCCC`). Inicia sesión una sola vez; el mismo código otra vez da el mismo `401`, y `recovery_codes_left` baja a `9`.

Para apagarlo: `POST /auth/2fa/disable` con `{ "password": "...", "code": "..." }` (se exigen las dos cosas, para que una sesión robada por sí sola no pueda quitar la protección).

## 3. Cómo funciona por dentro

```mermaid
sequenceDiagram
    participant C as Cliente
    participant A as AuthController
    participant S as SessionService
    participant T as auth_tickets
    C->>A: POST /auth/login (email, contraseña)
    A->>S: continueLogin(user)
    S->>T: emite "two_factor_login" (5 min, solo el hash)
    S-->>C: two_factor_required + desafío
    C->>A: POST /auth/2fa/verify (desafío, código)
    A->>T: lee el desafío (todavía no se consume)
    A->>A: verifica el TOTP (o el código de recuperación)
    A->>T: consume el desafío (un UPDATE)
    A->>S: issueSession(twoFactor = true)
    S-->>C: access_token + refresh_token
```

- **Configuración** (`TwoFactorService.startSetup`): un secreto aleatorio de 20 bytes (160 bits, el tamaño que recomienda el RFC 4226). Se cifra con **AES-256-GCM** (`SecretBox`) usando `TWO_FACTOR.ENCRYPTION_KEY`, y el texto guardado se ve como `v1.<iv>.<tag>.<data>`. El **contexto** `two_factor:<userId>` queda atado al texto cifrado, así que un secreto copiado a la fila de otro usuario no se descifra.
- **Confirmar** (`confirmSetup`): el primer código correcto activa `two_factor_enabled` y crea los 10 códigos de recuperación **en una sola transacción**. Cada código tiene 12 caracteres de un alfabeto sin caracteres parecidos (sin `0/O`, `1/I/L`), unos 59 bits aleatorios, y solo se guarda su **SHA-256**. Un hash rápido basta porque los códigos son aleatorios y largos; las contraseñas necesitan bcrypt porque las personas eligen contraseñas fáciles de adivinar.
- **Verificar** (`verifyTotp`): el código se acepta para el intervalo de 30 segundos anterior, actual o siguiente (desfase del reloj del teléfono) y **nunca el mismo intervalo dos veces** (el último intervalo usado se guarda en `users.two_factor_last_step`). Así, un código que alguien ve por encima de tu hombro no se puede reutilizar. El código puede contener espacios («123 456»).
- **El desafío** es una fila de `auth_tickets` (tipo `two_factor_login`, vida `TWO_FACTOR.CHALLENGE_TTL_SECONDS`, 300 s). Solo se guarda su SHA-256. Después de `TWO_FACTOR.MAX_ATTEMPTS` códigos incorrectos (5) se quema y la persona debe iniciar sesión otra vez. Consumirlo es un solo `UPDATE ... WHERE used_at IS NULL`, así que dos llamadas `verify` en paralelo no pueden tener éxito las dos.
- **Un rol puede exigir 2FA** (`TWO_FACTOR.REQUIRED_ROLES`). Sus usuarios reciben `two_factor_setup_required: true` y un desafío, y terminan con las rutas públicas `POST /auth/2fa/enroll` y `POST /auth/2fa/enroll/confirm` (la misma configuración y confirmación, pero identificadas por el desafío). No pueden apagarlo (`403`).
- **Eventos y auditoría.** `user.two_factor_enabled` y `user.two_factor_disabled` se publican después del commit y se escriben en la auditoría de seguridad, junto con los códigos fallidos. El secreto y los códigos nunca van a la auditoría.

| Llave | Por defecto | Qué hace |
|-----|---------|--------------|
| `TWO_FACTOR.ENCRYPTION_KEY` | vacía | Llave AES de los secretos. Vacía = el setup responde `503`. **Cambiarla vuelve ilegibles todos los secretos.** Usa `TENSHI_TWO_FACTOR_ENCRYPTION_KEY`. |
| `TWO_FACTOR.ISSUER` | `COMPANY.NAME` | Nombre que muestra la app. |
| `TWO_FACTOR.CHALLENGE_TTL_SECONDS` | `300` | Vida del desafío. |
| `TWO_FACTOR.MAX_ATTEMPTS` | `5` | Códigos incorrectos por desafío. |
| `TWO_FACTOR.REQUIRED_ROLES` | `[]` | Códigos de rol que deben usar 2FA. |
| `TWO_FACTOR.RECOVERY_CODES` | `10` | Códigos que se crean (máx. 50). |
| `TWO_FACTOR.RATE_LIMIT.*` | activo, 10 por 60 s | Límite de peticiones de cada `POST` de 2FA: por usuario con JWT, por IP del cliente sin él. |

Todas se aplican en vivo (sin reiniciar). La tabla completa está en [la referencia de configuración](../CONFIGURATION.md).

**Rutas.** Con un JWT: `GET /auth/2fa/status`, `POST /auth/2fa/setup`, `/confirm`, `/disable`. Sin JWT, con un desafío: `POST /auth/2fa/verify`, `/enroll`, `/enroll/confirm`. No necesitan permiso de rol: solo tocan los datos del usuario que llama.

## 4. Por qué se hizo así

- **TOTP, no SMS.** TOTP sigue los RFC públicos 4226 y 6238, no necesita proveedor ni dinero, funciona sin conexión y no se puede robar con SIM swapping. Descartados: los códigos por SMS (costo, entrega, SIM swap) y los códigos por correo (entonces el buzón es el único factor). Costo aceptado: la persona debe instalar una app.
- **El secreto se cifra, no se hashea.** El servidor debe **leer** el secreto para calcular el código, así que un hash no sirve. Cifrar con una llave que vive en la configuración (no en la base de datos) significa que una copia filtrada de la tabla `users` no entrega los secretos. Costo: si la llave se pierde o cambia, se pierden todos los secretos; ver la advertencia en `TWO_FACTOR.ENCRYPTION_KEY`.
- **Los códigos de recuperación se hashean, no se cifran.** Solo necesitan *compararse*, así que guardar el hash es más estricto.
- **Un código 2FA incorrecto cuenta como una contraseña incorrecta** (el mismo `AccountLock` del login, ver la [guía de auth](auth.md)). Si no, conocer la contraseña daría intentos ilimitados contra un código de 6 dígitos (1 en 1.000.000 cada uno).
- **El desafío es un ticket en la base de datos, no un JWT corto.** Un JWT no se puede revocar después de usarse; una fila se puede consumir exactamente una vez, en todos los procesos de un clúster. Es la misma tabla que usa el flujo de OAuth.
- **El flujo de login mantiene una sola salida** (`SessionService.issueSession`), así que una sesión abierta después del 2FA queda marcada como `two_factor: true` y aparece en la auditoría como cualquier otra.

## 5. Qué protege

- **Contraseña robada.** Sin el teléfono (o un código de recuperación) el login se detiene en el desafío.
- **Fuerza bruta del código.** El desafío muere después de 5 fallos, cada fallo cuenta para el bloqueo de la cuenta, y las rutas tienen un límite de peticiones («rate limit»).
- **Repetición («replay»).** Un intervalo nunca se acepta dos veces; un desafío y un código de recuperación funcionan una sola vez.
- **Base de datos filtrada.** Los secretos son texto cifrado AES-GCM atado a su usuario; los códigos de recuperación son hashes; el valor del desafío es un hash.
- **Manipulación.** GCM autentica: un texto cifrado alterado falla al descifrarse en lugar de dar un secreto equivocado.
- **Error común evitado:** mostrar el secreto otra vez más tarde. Después del paso 1 el secreto nunca se devuelve; para cambiar de teléfono, apaga el 2FA (con contraseña y código) y configúralo de nuevo.
- **Llave ausente.** Sin llave de cifrado el setup responde `503` indicando qué llave definir, y la razón real va al log del servidor, no al cliente.

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|------|----------|
| `test/unit/Totp.test.ts` | `HOTP (RFC 4226, appendix D)` y `TOTP (RFC 6238, appendix B)` usan los **vectores de prueba oficiales**. En `verifyTotp: window of ±1 step and no reuse` lee `never accepts the same step (or an older one) twice`. |
| `test/unit/SecretBoxAndCodes.test.ts` | `encrypts to a different text each time and decrypts back`, `refuses another owner, another key and a changed value`, y en `recovery codes` el alfabeto y el hash que ignora mayúsculas, espacios y guiones. |
| `test/e2e/TwoFactor.e2e.test.ts` | `setup answers the otpauth URI (2FA stays off), confirm turns it on with 10 recovery codes` (también comprueba que el secreto se guarda como texto cifrado `v1.`); `a login with 2FA answers a challenge, not the tokens; verify gives the tokens once`; `a recovery code logs in once`; `a challenge is burned after TWO_FACTOR.MAX_ATTEMPTS wrong codes; wrong codes count for the account lock`. |
| el mismo archivo | `a role in TWO_FACTOR.REQUIRED_ROLES must set it up before its first session, and cannot turn it off`, `disable needs the password and a code...`, `without TWO_FACTOR.ENCRYPTION_KEY the setup says what to set (503)` y `the audit has the 2FA changes and the failed codes; the secret is never in it`. |

## 7. Para entrevistas

**P:** ¿Cómo funciona un código TOTP si el teléfono y el servidor nunca hablan?
**R:** Los dos calculan `HMAC(secret, floor(unixTime / 30))` y se quedan con 6 dígitos (RFC 6238 sobre RFC 4226). Coinciden porque comparten el secreto y más o menos el mismo reloj; el servidor acepta un intervalo antes y uno después por el desfase del reloj.

**P:** ¿Por qué cifrar el secreto TOTP en lugar de hashearlo como una contraseña?
**R:** El servidor necesita el secreto mismo para calcular el código esperado, así que tiene que ser reversible. Tenshi usa AES-256-GCM con una llave fuera de la base de datos y el id del usuario como datos asociados, de modo que una filtración de la base de datos por sí sola no basta y un secreto no se puede mover a otra cuenta.

**P:** ¿Qué impide que alguien que ve un código válido lo use otra vez?
**R:** El servidor guarda el último intervalo aceptado en `two_factor_last_step` y rechaza el mismo intervalo o uno anterior. Sin eso, el código se podría reutilizar hasta por 90 segundos.

**P:** ¿Por qué los códigos de recuperación se guardan con SHA-256 y no con bcrypt?
**R:** Son aleatorios, de 12 caracteres de 31 símbolos (unos 59 bits), así que un atacante no puede adivinarlos sin conexión en un tiempo útil; un hash rápido basta. Las contraseñas las eligen las personas, por eso necesitan un hash lento.

**P:** ¿Por qué el desafío de 2FA es una fila de la base de datos y no un token firmado?
**R:** Una fila se puede consumir exactamente una vez con un solo `UPDATE` atómico en todos los procesos y puede contar los intentos fallidos. Un token firmado es válido hasta que expira y no puede contar intentos.

## 8. Pruébalo tú

El algoritmo se demuestra con los vectores de los RFC, sin base de datos:

```bash
npx jest test/unit/Totp.test.ts test/unit/SecretBoxAndCodes.test.ts
```

Observa `never accepts the same step (or an older one) twice` y `refuses another owner, another key and a changed value` en la lista de pruebas que pasan.

Para ver el flujo completo, arranca la app (`npm run dev`), inicia sesión como un usuario, llama a `POST /auth/2fa/setup` y pega `otpauth_uri` en un generador de QR gratuito o escribe `secret` en una app autenticadora. Confirma con el código y guarda los códigos de recuperación. Inicia sesión otra vez y fíjate en que recibes un `challenge` en lugar de tokens. Luego responde `POST /auth/2fa/verify` primero con un código incorrecto (`401`) y después con uno correcto. Por último inicia sesión otra vez y usa un código de recuperación: `GET /auth/2fa/status` muestra `recovery_codes_left: 9`.

---
**Anterior:** [Autenticación y OAuth](auth.md) · **Siguiente:** [Roles y permisos](roles-and-permissions.md) · **Índice:** [Índice de la documentación](../README.md)
