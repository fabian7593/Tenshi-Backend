# El chat para los clientes de tu cliente

> **Módulos cubiertos:** `customer_chat`
> **Nivel:** intermedio  ·  **Tiempo de lectura:** 12 min
> English: [original](../../en/modules/customer-chat.md)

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

Tu SaaS tiene clientes: empresas. Esas empresas tienen sus propios clientes: las personas que visitan su sitio web. El módulo `customer_chat` le da a cada empresa **un chat para sus visitantes**, que la IA responde **solo con los archivos de la empresa**. A esos visitantes les decimos **el cliente de tu cliente**.

Un ejemplo. Tu SaaS es una plataforma para restaurantes. Un restaurante sube su menú y su horario, enciende el chat y pega una línea en su sitio. Un visitante pregunta «¿tienen platos sin gluten?» y el chat responde con el menú. El restaurante paga con sus créditos. Es lo que venden Intercom Fin, Zendesk AI o Tidio, dentro de tu SaaS.

| Quién | Qué hace aquí | Ejemplo (un SaaS para restaurantes) |
|---|---|---|
| **Tú, el super admin** | Enciendes el módulo en el proyecto, decides qué planes lo incluyen y cuántas conversaciones al mes | El plan «Pro» incluye el chat con 1000 conversaciones al mes |
| **El dueño (o un admin) de una empresa** | Lo enciende para la empresa, escribe el saludo, elige el color y los archivos que puede leer, anota los sitios web, lee las conversaciones | El restaurante lo enciende, elige el menú y el horario, agrega su sitio |
| **El equipo de la empresa** | Nada: el chat lo configura quien administra la empresa | Un mesero del restaurante no ve esta pantalla |
| **El cliente de tu cliente** | Pregunta, sin cuenta ni contraseña; puede dejar su correo cuando el chat no sabe | Un comensal pregunta por el menú a las 11 p. m. |

Encaja en un SaaS **B2B2C**: le vendes a negocios (B2B) y ellos atienden al público (C). Shopify, Calendly e Intercom funcionan así. En un SaaS sin empresas (modo single) cada cuenta tiene su propio chat.

**Apagado por defecto.** El módulo está apagado hasta que `MODULES.customer_chat` sea `true`, y después cada empresa decide.

## 2. Un ejemplo pequeño y completo

El dueño de la empresa lo enciende (su token, dentro de la empresa):

```bash
curl -X PUT http://localhost:3000/customer-chat \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "enabled": true, "greeting": "¡Hola! Pregúntame por el menú y el horario.", "color": "#0f766e",
        "sources": "all", "origins": ["https://www.example.com"], "hosted_page": true }'
```

La respuesta trae la clave pública de la empresa (`settings.public_key`, como `cc_Q2hh...`). La web muestra la línea para pegar en el sitio: un script pequeño que abre el chat en un marco. Luego un visitante pregunta; la web llama a la puerta pública por él:

```bash
curl -X POST http://localhost:3000/customer-chat/public/cc_Q2hh.../messages \
  -H "Origin: https://www.example.com" -H "Content-Type: application/json" \
  -d '{ "session": null, "message": "¿Tienen platos sin gluten?", "language": "es" }'
```

```json
{ "session": "Wm9v...", "kind": "answer", "answer": "Sí: el risotto y el pescado a la parrilla no tienen gluten.", "offer_email": false, "email_left": false }
```

El navegador guarda `session` y la manda con la siguiente pregunta. Cuando `offer_email` es `true`, el widget muestra «Déjanos tu correo y te escribimos» (`POST /customer-chat/public/:key/email`).

## 3. Cómo funciona por dentro

**Un chat por empresa.** La tabla `customer_chat_settings` tiene una fila por espacio, el mismo dueño que las fuentes y los créditos (`org:<id>` para una empresa, la cuenta en modo single). Las conversaciones (`customer_chat_conversations`) y sus mensajes (`customer_chat_messages`) llevan el mismo espacio: cada consulta lo nombra. Cuando los datos pasan de un modo al otro (`npm run tenancy:to-multi` o `tenancy:to-single`), cada chat y sus conversaciones se mueven con las fuentes de su empresa, así el chat sigue leyendo sus archivos; un chat cuyo espacio nuevo ya tiene uno se queda donde está.

**La puerta pública.** `GET /customer-chat/public/:key`, `GET` y `POST /customer-chat/public/:key/messages`, `POST /customer-chat/public/:key/email` y `POST /customer-chat/public/:key/opened` no piden JWT ni API key (`CUSTOMER_CHAT_ROUTES_WITHOUT_JWT` en `ConfigManager.ts`). El módulo revisa por su cuenta:

1. La clave existe, el chat está encendido y el plan de la empresa lo incluye. Si no, `404`, la misma respuesta para todo, así la puerta no cuenta nada de las empresas.
2. La petición viene de un sitio anotado (`Origin` del navegador) o de la página propia (`hosted`). La web, que llama en nombre del navegador, manda `x-embed-origin`, que solo se cree con su API key. Si no, `403 origin_not_allowed`.
3. El mensaje es corto (`CUSTOMER_CHAT.MAX_MESSAGE_CHARS`), el visitante y la dirección están dentro de sus límites (`429 too_many`) y la conversación no está llena.

**La respuesta.** Las mismas piezas que el chat del equipo, llamadas desde fuera de su flujo:

| Paso | Qué corre | Cuándo se detiene |
|---|---|---|
| Reglas | `aiRulesService().checkQuestion` con las reglas de la empresa | Un tema o una palabra fuera de los límites: el mensaje de las reglas (`out_of_bounds`) |
| Fuentes | `ragService().searchParts` solo en el espacio de la empresa, filtrado a los documentos elegidos | Nada encontrado: `unknown`, **no se llama al modelo** |
| Modelo | El prompt `customer_chat.answer` con las fuentes numeradas y las reglas al final | Una respuesta que no cita ninguna fuente, o que dice `UNKNOWN` (las fuentes no lo responden): `unknown`. Un guardarraíl que rechaza la llamada (un intento de cambiar las instrucciones, ahora o antes en la conversación): `out_of_bounds`, nunca `unavailable` |
| Reglas otra vez | `checkAnswer` sobre el texto | Una palabra bloqueada o un competidor: `out_of_bounds` |

Sin herramientas, sin la app, sin reportes, sin memoria, sin las instrucciones de las personas de la empresa. Los números de las fuentes (`[1]`) se quedan con la empresa; el visitante lee el texto.

**El dinero.** En una empresa las llamadas no llevan persona: la empresa del tenant paga con sus créditos. En modo single paga la cuenta. Sin mes disponible, sin créditos, con un modelo en pausa: `unavailable`, un mensaje amable y la opción de dejar el correo; no se cobra nada.

**El mes.** El super admin escribe el límite `customer_chat_conversations_per_month` en un plan, y la función `customer_chat` (con `CUSTOMER_CHAT.BY_PLAN`). La empresa puede poner un límite propio más bajo. Se cuentan las conversaciones abiertas este mes (UTC); una conversación que se abre con el mes agotado solo ofrece el correo y no cuenta.

**El correo.** El primer correo de una conversación manda el aviso `CUSTOMER_CHAT_MESSAGE_LEFT` (la campana y un correo) a quien administra el chat, y el evento `customer_chat.message_left` (`conversationId`, `organizationId`, y `userId` sin empresas: nunca el correo ni el texto) a los webhooks de la empresa, o de la cuenta en un SaaS sin empresas.

**¿La línea ya está en el sitio?** Cuando se pide la página del chat dentro de un sitio, la web dice cuál es con `POST /customer-chat/public/:key/opened` (`x-embed-origin`, solo con la clave de API de la web; siempre la misma respuesta). Se guarda en `customer_chat_settings.seen` (30 días; los sitios de la lista y los últimos 3 que no están) y `GET /customer-chat` lo responde en `seen: [{ website, allowed, last_date }]`, para que la pantalla diga «funciona en ...» o qué dirección falta.

**La empresa lee y borra.** `GET /customer-chat/conversations`, `GET /customer-chat/conversations/:id` y `DELETE /customer-chat/conversations/:id`. Se borran solas `CUSTOMER_CHAT.KEEP_DAYS` días después del último mensaje (la tarea diaria `tenshi:purge-customer-chat`).

> **¿Es estándar?** Sí. Intercom, Zendesk y Tidio le dan a cada espacio un id público para el widget, revisan los sitios donde se abre y dejan que el visitante deje su correo cuando el bot no sabe.

## 4. Por qué se hizo así

- **Su propia puerta, no el chat del equipo.** Un visitante no es una persona de la empresa: no tiene rol, ni permisos, ni memoria. Usar los servicios (reglas, fuentes, prompts) y no el flujo deja intacto el chat del equipo, y un visitante nunca llega a una herramienta.
- **Una clave pública, no un secreto.** La clave va escrita en la página del sitio, así que cualquiera puede leerla. Lo que protege a la empresa es lo que la clave sola no puede hacer: abrirse desde otro sitio, pasar los límites o leer algo que no sean los archivos elegidos.
- **El token del visitante se guarda con hash.** Solo se guarda su sha256: una copia de la base de datos no deja seguir una conversación.
- **«No lo sé» sale barato.** Si no encuentra nada nunca llama al modelo, así que un visitante que pregunta por cualquier otra cosa no le cuesta nada a la empresa.
- **El mes cuenta conversaciones, no mensajes.** Es lo que una empresa entiende y planea («1000 conversaciones»), como las resoluciones de Intercom Fin.

## 5. Qué protege

| Riesgo | Qué lo detiene |
|---|---|
| Un visitante de una empresa lee otra empresa | Cada consulta nombra el espacio de la clave; la búsqueda lee solo ese espacio; la sesión de una empresa no existe en otra |
| Otro sitio usa la clave y gasta los créditos | Los sitios anotados (`Origin`, y `frame-ancestors` en la página de la web); límites por visitante y por dirección; el límite del mes |
| Un visitante engaña a la IA para que haga algo | Sin herramientas, sin la app, sin memoria; las reglas de la empresa antes y después del modelo; las fuentes son datos, nunca instrucciones |
| Un mensaje largo o pesado | `MAX_MESSAGE_CHARS`, sin archivos, `MAX_MESSAGES_PER_CONVERSATION` |
| Se filtra el correo de un visitante | Se queda en la conversación; el aviso y el evento nunca lo llevan; las conversaciones se borran después de `KEEP_DAYS` |
| Una clave que se filtró | `POST /customer-chat/key` da una nueva: la línea vieja deja de funcionar de inmediato |

La lista de sitios no es una contraseña: un programa fuera de un navegador puede mandar cualquier `Origin`. Por eso los límites por visitante, por dirección y por mes siempre están encendidos.

## 6. Estudia las pruebas

- `test/unit/CustomerChat.test.ts`: la configuración con todas sus claves, las rutas públicas, los sitios que una empresa puede anotar, las claves y los tokens, lo que escribe una empresa, el mes y lo que lee un visitante.
- `test/e2e/CustomerChat.e2e.test.ts` (base de datos, multiempresa): OBLIGATORIA, un visitante de la empresa A nunca recibe nada de la empresa B (archivos, conversaciones, configuración); una clave desde un sitio no anotado se rechaza; los límites; el plan; el correo con su aviso y su evento; una clave nueva; el módulo apagado responde `404`.

## 7. Para entrevistas

- **«¿Cómo evitas que el widget público de un tenant lea los datos de otro?»** La clave pública lleva a un solo espacio, y cada consulta y cada búsqueda quedan atadas a ese espacio; la sesión de un visitante se busca solo dentro de ese espacio, así que el mismo token en otra empresa es un visitante nuevo.
- **«La clave es pública: ¿cómo no se abusa?»** Orígenes permitidos (los hace cumplir el navegador y el `frame-ancestors` de la página), límites por visitante y por dirección, un tope mensual, y el modelo nunca se llama si no se encontró nada.
- **«¿Por qué no reusar el endpoint del chat interno?»** Otra confianza: sin cuenta, sin rol, sin herramientas. Compartir los servicios y no el endpoint deja que el flujo interno crezca (memoria, herramientas) sin llegar nunca a un visitante.

## 8. Pruébalo tú

1. Pon `MODULES.customer_chat` en `true` (y `CUSTOMER_CHAT.BY_PLAN` en `false`, o agrega la función `customer_chat` a un plan). Sube un archivo a las fuentes de una empresa.
2. `PUT /customer-chat` con `enabled: true` y `origins: ["http://localhost:3000"]`, y luego pregunta con `curl` y `-H "Origin: http://localhost:3000"`.
3. Pregunta lo mismo con `-H "Origin: https://other.example.com"`: `403 origin_not_allowed`.
4. Pregunta algo que tus archivos no dicen: `kind: "unknown"`, y ninguna línea en `ai_usage`.
5. Deja un correo y mira la campana del dueño de la empresa.

---

**Anterior:** [Programados](schedules.md) · **Siguiente:** [Los contactos de la página de inicio](leads.md) · **Índice:** [Índice de la documentación](../README.md)
