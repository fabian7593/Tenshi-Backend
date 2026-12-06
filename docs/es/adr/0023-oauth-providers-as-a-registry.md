# 0023. Proveedores de inicio de sesión como registro (Strategy + Registry)

> English: [docs/en/adr/0023-oauth-providers-as-a-registry.md](../../en/adr/0023-oauth-providers-as-a-registry.md)

**Estado:** aceptada

## Contexto

En 2.0 el inicio de sesión social conocía tres proveedores por nombre: una lista cerrada (`KNOWN_OAUTH_PROVIDERS`), un `switch` en la fábrica que construía el adaptador, un tipo cerrado (`OAuthProviderKind`) y la lista que recorrían las capacidades y el guardián de arranque. Agregar un proveedor significaba editar cuatro lugares del framework, y un proyecto que usa Tenshi no podía agregar el suyo (un proveedor de identidad de una empresa, uno regional) sin hacer un fork. Al mismo tiempo, el núcleo (rutas, cuentas, sesiones, 2FA) no se preocupa por **cuál** proveedor autenticó a una persona: necesita un nombre, una dirección a la que enviar el navegador y, al final, «quién es esta persona».

## Decisión

- **Un proveedor es una definición registrada en un solo lugar.** `registerOAuthProvider(definition)` (`tenshi/oauth/OAuthProviderRegistry.ts`) recibe el `name` (`[a-z0-9][a-z0-9_-]{1,29}`), un `kind` de texto libre, las direcciones y scopes por defecto, `create(settings, dependencies)` que devuelve un `IOAuthProvider`, y opcionalmente `trustsEmail(profile)` y un `label` para los correos. Google, GitHub y LinkedIn se registran igual cuando carga el módulo: no tienen un camino privilegiado.
- **Strategy:** el adaptador (`IOAuthProvider`: `authorizationUrl` y `exchangeCode`) es la pieza intercambiable; `OidcProvider` ya hace el trabajo de todo proveedor OpenID Connect, así que uno nuevo son pocas líneas. **Registry:** la fábrica, `resolveOAuthProvider`, las capacidades y `StartupGuard` le preguntan al registro; ninguno nombra un proveedor.
- **La configuración es por nombre, no por proveedor.** `OAUTH.PROVIDERS.<NAME>` y `TENSHI_OAUTH_<NAME>_CLIENT_ID|CLIENT_SECRET|REDIRECT_URI` sirven para todo proveedor registrado (el `-` del nombre se escribe `_`).
- **El registro protege las rutas.** Rechaza un nombre no válido, uno **reservado** (los segmentos de `/auth/oauth`: `identities`, `exchange`, `link`, `start`, `callback`, `confirm`, `unlink`), un nombre registrado dos veces y dos nombres que compartirían una clave de configuración. Cada rechazo es un error que dice qué cambiar.
- **El registro ocurre al arrancar, en código.** El proyecto llama a `registerOAuthProvider` antes de levantar el servidor; en producción `StartupGuard` rechaza un proveedor que la configuración enciende pero nadie registró.
- **Esta decisión no trae ningún proveedor nuevo.** Google, GitHub y LinkedIn siguen siendo los únicos que Tenshi incluye.

## Alternativas consideradas

- **Mantener la lista cerrada y agregar proveedores editando el framework.** Simple, y lo que hacía 2.0, pero cada proveedor es una versión del framework y un proyecto no puede tener el suyo.
- **Una carpeta de plugins que se escanea al arrancar (`providers/*.ts`).** Magia oculta: el orden de carga, los errores de un archivo malo y el tipado de la definición se ven peor que una llamada explícita. Un proyecto igual puede hacer su propio escaneo y llamar a `registerOAuthProvider`.
- **Solo configuración (un proveedor OIDC genérico descrito en el JSON: emisor, endpoints).** Cubre el caso común sin código, pero no los proveedores tipo GitHub (OAuth 2 con su propia API) y no da lugar para `trustsEmail` ni para un perfil propio. El registro puede guardar una definición genérica así más adelante sin cambiar el núcleo.
- **Usar Passport.js o Auth.js directamente.** Ambos son grandes, traen su propio modelo de sesión y de usuario, y Tenshi ya tiene sus sesiones, 2FA y cuentas. Tomamos su idea (estrategias en un registro), no su código.

## Consecuencias

- Un proyecto agrega un proveedor de inicio de sesión sin editar Tenshi; el núcleo no se toca. El costo: quien registra uno es dueño de que sea correcto (las comprobaciones de un token OpenID Connect están en `OidcProvider`; un adaptador que no es OIDC debe verificar lo que dice el proveedor).
- `KNOWN_OAUTH_PROVIDERS`, `OAuthProviderKind`, `IOAuthProvider.usesOpenIdConnect` y el ajuste `USERINFO_URL` desaparecen (nada los usaba): es un cambio de 2.1 listado en `UPGRADING`.
- El nombre de un proveedor se guarda en `oauth_identities.provider` (30 caracteres) y es parte de la URL, así que renombrar un proveedor registrado deja huérfanas sus identidades: trata el nombre como parte del contrato.
- El registro es global al proceso (un mapa a nivel de módulo), como el registro de correos. Las pruebas que registran uno deben quitarlo (`unregisterOAuthProvider`).

## Guías y pruebas relacionadas

- [Autenticación y OAuth](../modules/auth.md) (registrar tu propio proveedor, el flujo de vinculación, los códigos de error), [Configuración](../CONFIGURATION.md) (`OAUTH.*`), [Actualización](../UPGRADING.md)
- `test/unit/OAuthProviders.test.ts`, `test/e2e/OAuth.e2e.test.ts`
