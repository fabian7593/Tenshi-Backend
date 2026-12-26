# Seguridad

> English: [docs/en/SECURITY.md](../en/SECURITY.md)

Qué protege a un SaaS hecho con Tenshi, contado como diez ataques y lo que responde cada uno. Después: la fila de guardias por la que pasa toda petición, qué cambia con varios procesos o servidores, dónde queda escrito cada evento y qué te toca a ti. Las respuestas de esta página salen de hacer los ataques contra una aplicación real creada con el generador.

Para avisar de un problema del propio Tenshi, sigue la [política de seguridad](../../SECURITY.md).

## Contenido

- [Diez ataques y sus respuestas](#diez-ataques-y-sus-respuestas)
- [La fila de guardias](#la-fila-de-guardias)
- [Los límites](#los-límites)
- [Varios procesos o servidores](#varios-procesos-o-servidores)
- [La auditoría y los registros](#la-auditoría-y-los-registros)
- [Antes de publicar](#antes-de-publicar)
- [Los ataques también son pruebas](#los-ataques-también-son-pruebas)
- [Lo que te toca a ti](#lo-que-te-toca-a-ti)

## Diez ataques y sus respuestas

| # | El ataque | Qué responde Tenshi | Por qué | Más |
|---|---|---|---|---|
| 1 | 1.500 peticiones en un segundo | `429` desde la petición 1.201, con `Retry-After` | El rate limit cuenta por dirección | [Los límites](#los-límites) |
| 2 | Adivinar la contraseña de una persona | La cuenta se cierra 15 minutos al tercer error. Ni la contraseña correcta entra | `SERVER.FAIL_LOGIN_MAX_NUMBER` y `FAIL_LOGIN_LOCK_MINUTES`. Mientras alguien adivina, la respuesta es la misma, exista o no ese correo | [Autenticación](modules/auth.md) |
| 3 | Robar la sesión y usar una llave de renovar ya gastada | `401`, y se cierra la sesión entera | Cada `refresh_token` sirve una vez (`JWT.REFRESH_TOKEN.ROTATE`). Una gastada quiere decir que la tienen dos personas | [Autenticación](modules/auth.md) |
| 4 | Alguien del equipo borra sin permiso | `403` | Cada ruta dice qué permiso pide (`isValidateRole`). Nadie puede dar un rol como el suyo o más alto, ni un permiso que no tiene | [Roles y permisos](modules/roles-and-permissions.md) |
| 5 | Otra empresa adivina el número de una ficha | `404`, como si no existiera | Un `403` ya sería una pista. El repositorio agrega la empresa a cada consulta, y sin empresa la consulta no corre (`TENANT_REQUIRED`) | [Multi-tenant](modules/multi-tenant.md) |
| 6 | Escribir SQL en el buscador | 0 resultados | Lo que escribe la persona viaja aparte, como un valor (`?`), y nunca como parte de la orden | [Pruebas](TESTING.md#las-pruebas-de-convenciones) |
| 7 | Mandar un campo de más, como `tenant_id` | Se ignora | Solo entran los campos que declara tu DTO | [Ciclo de una petición](core/request-lifecycle.md) |
| 8 | Una página falsa llama a tu backend | El navegador no le entrega la respuesta | No está en `SERVER.CORS.ALLOWED_ORIGINS` | [Configuración](CONFIGURATION.md) |
| 9 | Un documento con una orden escondida para la IA | Se lee como un dato, no como una orden | El texto de afuera va cercado. La IA solo usa lo que esa persona podría usar, y para enviar algo afuera espera a que una persona diga que sí | [Guardrails](modules/guardrails.md) |
| 10 | Un aviso de pago falso | `400`, y nada cambia | No trae la firma del proveedor. Y un cobro repetido no se cobra dos veces: cada pago tiene su propia `Idempotency-Key` | [Pagos](modules/payments.md) |

La contraseña nunca se guarda: se guarda su hash (`bcrypt`), que no se puede devolver a la contraseña. Se puede pedir por rol un segundo paso con un código del teléfono ([Dos factores](modules/two-factor.md)). Cada persona ve dónde está abierta su cuenta y cierra la que no conoce.

## La fila de guardias

En programación se llaman **middleware**: código que corre antes que el tuyo. Van siempre en el mismo orden (`tenshi/app/App.ts`), y si uno dice que no, la petición termina ahí y tu código ni se entera.

| Orden | Guardia | Qué mira |
|---|---|---|
| 1 | `RequestIdMiddleware` | Le pone un número a la petición. Lo llevan la auditoría, los registros y la respuesta |
| 2 | `CorsHandlerMiddleware` | Desde qué página viene |
| 3 | `express.json({ limit: '1mb' })` | Que no pese demasiado |
| 4 | `RateLimitMiddleware` | Cuántas lleva ya esa dirección |
| 5 | `StartMiddleware` | La clave de la aplicación, la sesión y la empresa |
| 6 | `isValidateRole("PATIENT")` | En tu ruta: si esa persona tiene el permiso |

Entre ellos están las rutas de salud, el modo de mantenimiento, el cuerpo firmado de los webhooks de pagos y las cabeceras de seguridad (Helmet). El viaje completo de una petición está en [Ciclo de una petición](core/request-lifecycle.md).

## Los límites

Cada puerta tiene su propio límite, encima del general. Estos son los valores de la plantilla; todos están en `tenshi-config.json` y cambian sin reiniciar.

| Puerta | Peticiones por minuto | Opción |
|---|---|---|
| Toda la aplicación, por dirección | 1.200 | `SERVER.RATE_LIMIT` |
| Entrar, registrarse y recuperar la contraseña, por dirección | 60 | `SERVER.SIGN_IN_RATE_LIMIT` |
| La IA, por persona | 30 | `AI.RATE_LIMIT` |
| El segundo paso | 10 | `TWO_FACTOR.RATE_LIMIT` |
| Entrar con Google y otros | 30 | `OAUTH.RATE_LIMIT` |
| Los avisos del proveedor de pagos | 120 | `PAYMENTS.WEBHOOK_RATE_LIMIT` |
| El servidor MCP, por persona | 60 | `MCP.SERVER.RATE_LIMIT` |

**¿Qué número elijo?** Las personas de una oficina comparten una dirección, y una página de Tenshi Frontend pide unas 25 peticiones. 1.200 son unas 48 páginas por minuto para una oficina. Para una oficina más grande, 25 × las páginas que abren en un minuto. Detrás de un proxy, ajusta `SERVER.TRUST_PROXY`, o todos los visitantes cuentan como una sola dirección.

## Varios procesos o servidores

Cada proceso tiene su propia memoria. Si el límite se cuenta ahí, con cuatro procesos el atacante tiene cuatro veces más intentos: 4 × 1.200 = 4.800. Por eso lo importante vive afuera, donde todos lo ven:

| Qué | Dónde | Opción |
|---|---|---|
| Las sesiones cerradas | La base de datos (así viene) | `JWT.REVOCATION_STORE`: `"database"` |
| El contador de los límites | La base de datos | `SERVER.RATE_LIMIT.STORE`: `"database"` |
| La caché | Redis | `CACHE.DRIVER`: `"redis"`, y su dirección en `TENSHI_REDIS_URL` |
| Las tareas programadas | Un candado, para que cada una corra en un solo lugar | Nada que ajustar |

Con un proceso, deja lo que viene: es más rápido y no hay nada que compartir. Con dos o más, en un servidor o en varios, cambia el contador y la caché. Lo demás está en [Despliegue](DEPLOYMENT.md#estado-compartido-con-varios-procesos).

## La auditoría y los registros

Son dos cosas distintas:

| | La auditoría | Los registros |
|---|---|---|
| Contesta | Quién hizo qué, cuándo y desde dónde | Qué pasó dentro del servidor |
| Ejemplo | «Alguien falló cinco veces al entrar con esta cuenta» | Un aviso, un error y su traza |
| Miras ahí | Cuando tienes que saber quién | Cuando algo no funciona |
| Cuánto dura | Un año; la seguridad, dos (`AUDIT.RETENTION_DAYS`, `AUDIT.SECURITY_RETENTION_DAYS`) | Hasta que los limpies: la tabla crece, así que planéalo |

Los eventos de seguridad se escriben siempre, aunque `AUDIT.ENABLED` esté apagado. Las contraseñas, los tokens y los códigos salen tapados (`"***"`). Cada línea lleva el número de su petición, así que un solo número junta toda la historia. Más en [Auditoría y registros](modules/audit-and-logs.md).

## Antes de publicar

El error más común es publicar con la configuración de las pruebas. En producción, Tenshi no arranca con ella: dice por su nombre qué falta y nunca muestra un valor. Pregúntale antes de desplegar:

```bash
npm run tenshi config check -- --env=prod
```

## Los ataques también son pruebas

Corren con cada cambio que subes. Si una puerta queda abierta, una prueba falla:

| Ataque | Prueba |
|---|---|
| Demasiadas peticiones | `test/unit/RateLimitMiddleware.test.ts` |
| La sesión y los roles | `test/e2e/RbacSessions.e2e.test.ts` |
| Otra empresa | `test/e2e/TenancyIsolation.e2e.test.ts` |
| SQL pegado al texto | `test/unit/SqlInjectionGuard.test.ts` |
| Varios procesos | `test/integration/ClusterState.test.ts` |
| La configuración de las pruebas en producción | `test/unit/StartupGuard.test.ts` |
| Órdenes para la IA | `test/unit/OwaspLlmTop10.test.ts` |

`SqlInjectionGuard` lee el código fuente: falla si alguien arma una consulta pegando un valor dentro del texto.

## Lo que te toca a ti

Ningún sistema es cien por ciento seguro. Lo de afuera es tuyo:

- **HTTPS**, con tu proveedor o tu proxy.
- **Copias de seguridad** de los datos y, en otro lugar, de las claves de cifrado.
- **Actualizar** Tenshi, sus paquetes y el servidor.
- **El segundo paso** para quien administra la plataforma.

La lista completa está en la [política de seguridad](../../SECURITY.md#hardening-checklist-for-operators) (en inglés).

---

**Anterior:** [Despliegue](DEPLOYMENT.md) · **Siguiente:** [Pruebas](TESTING.md) · **Índice:** [Índice de la documentación](README.md)
