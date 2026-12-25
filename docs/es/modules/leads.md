# Los contactos de la página de inicio

> **Módulos cubiertos:** `leads`
> **Nivel:** principiante  ·  **Tiempo de lectura:** 6 min
> English: [original](../../en/modules/leads.md)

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

No todo SaaS se vende con un botón de registro. Algunos los muestra primero una persona, y otros todavía no existen y quieren saber quién está esperando. Los dos necesitan lo mismo: un formulario en la página de inicio que pide un correo, y un lugar donde el equipo lo lee.

| La página de inicio dice | La persona deja | `kind` |
|---|---|---|
| «Pide una demostración» | Su correo y, si quiere, su nombre, su empresa y un mensaje | `demo` |
| «Avísame cuando abra» | Su correo | `waitlist` |

**¿Lo necesito?** Si la gente crea su cuenta sola, no: déjalo apagado. Enciéndelo cuando la página de inicio es del tipo *demostración* o *lista de espera*.

Los contactos son de **la plataforma** (quien maneja el SaaS), nunca de una empresa. Un contacto no es un usuario: no tiene contraseña y no puede entrar. Está apagado por defecto. `npm run tenshi module enable leads` lo enciende, o a mano:

```json
{ "MODULES": { "leads": true } }
```

La primera vez, crea su tabla y arranca otra vez el backend: `npm run tenshi migrate run`.

La web lee `leads` en `GET /app/capabilities` y solo entonces muestra el formulario y la pantalla Plataforma › Contactos.

## 2. Un ejemplo pequeño y completo

**Paso 1, alguien llena el formulario.** No hay cuenta: solo la clave de la API, que tiene el servidor del front end.

```bash
curl -X POST http://localhost:3000/leads \
  -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "kind": "demo", "email": "maria@example.com", "name": "Maria Rojas", "company": "Corner Bakery", "message": "Can we see it on Thursday?", "language": "en" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "received": true },
  "info": "Insert Entry Successful"
}
```

**Paso 2, el equipo se entera.** Los super admins reciben un aviso en la campana y por correo: *Alguien pidió una demostración*, con un botón a los contactos.

**Paso 3, el equipo lo lee y le da seguimiento.**

```bash
curl "http://localhost:3000/leads/get_all?status=new&q=bakery" \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```bash
curl -X PUT "http://localhost:3000/leads/edit?id=14" \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "status": "contacted", "notes": "Demo on Thursday at 10" }'
```

| `status` | Significa |
|---|---|
| `new` | Nadie le ha escrito todavía |
| `contacted` | Alguien ya le escribió |
| `won` | Compró |
| `lost` | No va a comprar |

Lo que la persona escribió nunca cambia. `DELETE /leads/delete?id=` borra la fila para siempre: úsalo cuando alguien te pide que lo olvides.

## 3. Cómo funciona por dentro

- **El formulario** es `POST /leads`: `LeadValidations` lo lee (todos los campos malos a la vez) y `LeadService.receive` lo guarda.
- **Un correo que ya está esperando no agrega nada**: una fila en la lista de espera, y tres solicitudes de demostración que nadie ha respondido. La respuesta es la misma.
- **Los avisos** van a la gente de la plataforma que puede leer los contactos (`lead.get_all`): `LEAD_DEMO` por cada demostración, y `LEAD_WAITLIST` una vez al día como máximo, porque una lista de espera puede crecer por miles. Sus textos se editan como cualquier otro, y cada persona los puede apagar (tema *Contactos de la página de inicio*).
- **El evento `lead.created`** (`leadId`, `kind`) es para tu código: envía el contacto a tu CRM desde un suscriptor.
- **Los permisos** son `lead.get_all`, `lead.update` y `lead.delete`, de la plataforma. El super admin los tiene; dáselos a un rol de ventas si tienes uno.
- **La tarea diaria `tenshi:purge-leads`** borra los contactos más viejos que `LEADS.KEEP_DAYS` (un año).

Ajustes: [CONFIGURATION, LEADS](../CONFIGURATION.md#leads).

## 4. Por qué se hizo así

- **No es la tabla de usuarios.** Quien pide una demostración no aceptó tus términos ni eligió una contraseña. Mezclarlos contaría en cada reporte a gente que no existe.
- **La respuesta nunca cambia.** «Este correo ya está en la lista» le dice a un extraño quién se interesa por tu producto.
- **Aquí no hay un CRM.** Cuatro estados y una nota alcanzan para no perder a nadie. Cuando un equipo necesita más, el evento lleva el contacto a la herramienta que ya usa.
- **Tiene fecha de fin.** Son datos de gente que no es tu cliente; guardarlos para siempre es un riesgo sin beneficio.

## 5. Qué protege

| Riesgo | Qué lo detiene |
|---|---|
| Los robots | Un campo que la gente no ve (`website`): si trae algo, no se guarda nada y la respuesta es la misma. Y un límite por visitante, `LEADS.RATE_LIMIT` (5 cada 10 minutos) |
| Averiguar quién preguntó | Siempre la misma respuesta |
| Datos personales en correos y registros | El aviso, el evento y la auditoría nunca llevan el correo, el mensaje ni las notas: la auditoría dice qué campos cambiaron |
| Que los lea alguien de una empresa | Son de la plataforma: un cliente recibe `403`, y el dueño de una empresa también |
| El derecho al olvido | Eliminar borra la fila; y si esa persona abrió una cuenta, lo que dejó aquí va con su [exportación y su eliminación](privacy.md) |

## 6. Estudia las pruebas

| Prueba | Qué demuestra |
|---|---|
| `test/unit/Leads.test.ts` | Qué acepta el formulario, los ajustes y los textos de los avisos en cada idioma |
| `test/e2e/Leads.e2e.test.ts` | El recorrido completo contra la base de datos: el visitante, el aviso, el equipo, un cliente que no puede, la eliminación |

## 7. Para entrevistas

- *¿Por qué el formulario le responde 200 a un robot?* Un error le diría qué campo lo delató. Cree que funcionó y se va.
- *¿Por qué una lista de espera no envía un correo por persona?* El día que salga bien sería el día en que el equipo deja de leer los avisos.
- *¿Por qué alcanza con la clave de la API?* El navegador nunca la tiene: el servidor del front end envía el formulario, así que el límite y el campo oculto se revisan antes de que algo llegue a la API.

## 8. Pruébalo tú

1. Pon `MODULES.leads` en `true`, ejecuta `npm run tenshi migrate run` y arranca otra vez el backend.
2. Envía dos veces el formulario del paso 1 con `"kind": "waitlist"`, y mira cuántas filas hay.
3. Escribe un suscriptor de `lead.created` que escriba una línea en el registro, y envía un tercero.

---

**Anterior:** [El chat para los clientes de tu cliente](customer-chat.md) · **Siguiente:** [Webhooks](webhooks.md) · **Índice:** [Índice de la documentación](../README.md)
