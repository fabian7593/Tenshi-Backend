# Modelos de SaaS: quién lo usa, quién paga y qué se enciende

> English: [original](../en/SAAS-MODELS.md)
> **Nivel:** de principiante a intermedio  ·  **Tiempo de lectura:** 30 min

Hay pocas formas de organizar un SaaS, y casi todos los productos que conoces usan una de ellas. Esta guía muestra cada una con un producto real que cualquiera puede mirar, cómo funciona en Tenshi, los **interruptores exactos** que se escriben, qué tiene de bueno y de malo, y si es estándar de la industria. Después hace lo mismo con las formas de cobrar.

Es la guía técnica. Si quieres lo mismo sin palabras técnicas (para decidir el negocio o para enseñárselo a alguien), lee [Qué puedes construir con Tenshi](WHAT-YOU-CAN-BUILD.md). El detalle del instalador está en [Elige la forma de tu producto](PRODUCT-SHAPES.md).

Los productos reales de abajo son **ejemplos del modelo**. Ninguno usa Tenshi, y sus precios cambian: mira sus páginas.

## ¿Cuál elijo?

Lo deciden dos preguntas, en este orden:

1. **¿Quién entra?** Una persona sola, un equipo, o una agencia que además deja entrar a sus clientes.
2. **¿Quién te paga?** Esa persona, la empresa, o la agencia por todos sus clientes.

| Tu cliente es... | Modelo | Forma del instalador |
|---|---|---|
| Una persona que lo usa sola y lo paga sola | [Personal](#21-personal) | `--shape=personal` (por defecto) |
| Una empresa que invita a su equipo | [Equipo](#22-equipo-una-cuenta-en-muchas-empresas) | `--shape=team` |
| Un equipo, y a veces una persona sola | [Equipo que también se vende a una persona](#23-equipo-que-también-se-vende-a-una-persona) | `--shape=team-solo` |
| Una agencia que le da **a cada cliente su propio espacio**, y el cliente también entra | [Agencia](#24-agencia-con-espacios-de-cliente) | `--shape=agency` |
| Una empresa que lleva muchas marcas, tiendas o proyectos, y **nadie de ellos entra** | [Una empresa con sus propias marcas](#25-una-empresa-con-sus-propias-marcas) | `--shape=team` (o `personal`) |

¿No estás seguro? Toma el más simple que les sirva a tus **primeros diez clientes**, o deja que la skill `tenshi-saas-shape` te pregunte y ponga los interruptores ([Las skills](SKILLS.md)). De `personal` a empresas se pasa después sin perder datos, y el interruptor de agencia se enciende cuando quieras ([sección 6](#6-cambiar-de-modelo-después)).

## Contenido

- [¿Cuál elijo?](#cuál-elijo)
- [1. Quién es quién](#1-quién-es-quién)
- [2. Los cinco modelos](#2-los-cinco-modelos)
- [3. Un ejemplo completo: una plataforma de redes sociales para agencias](#3-un-ejemplo-completo-una-plataforma-de-redes-sociales-para-agencias)
- [4. Cómo cobrar](#4-cómo-cobrar)
- [5. Qué se puede y qué no](#5-qué-se-puede-y-qué-no)
- [6. Cambiar de modelo después](#6-cambiar-de-modelo-después)
- [7. Dónde leer más](#7-dónde-leer-más)

## 1. Quién es quién

Aquí empiezan casi todas las confusiones, así que primero se fijan estos nombres.

| Quién | Qué puede hacer | Qué debería hacer | ¿Paga? |
|---|---|---|---|
| **Super admin** | El dueño del SaaS: tú. Crea los planes y los precios, ve todas las empresas, todos los pagos y las métricas, y puede suspender una empresa o entrar en ella como soporte | Manejar el negocio: planes, precios, créditos, soporte. Nunca trabajar dentro de la empresa de un cliente sin un motivo | No. **Cobra** |
| **Dueño de una empresa** | Una persona que se registra en tu SaaS para obtener lo que ofrece: tu cliente. Crea la empresa, elige el plan y, si tu SaaS tiene equipos, invita al equipo. Puede tener varias empresas con la misma cuenta | Elegir el plan, invitar al equipo, decidir los ajustes de la empresa (su IA, sus integraciones) | **Sí**, por cada empresa |
| **Administrador de una empresa** | Ayuda al dueño: invita y quita personas, da roles, cambia los ajustes de la empresa. No puede borrar la empresa ni cambiar a su dueño | Mantener en orden el equipo y los ajustes, para que el dueño no tenga que hacerlo | No |
| **Miembro** | Hace el trabajo para el que existe el SaaS, con los permisos de su rol. En un SaaS para una persona no hay miembros | Usar el producto. Pedirle a un administrador lo que su rol no incluye | No, a menos que cree su propia empresa |
| **Dueño de una agencia** | Solo en un SaaS donde una cuenta maneja varios negocios. Lo mismo que un dueño, pero su empresa tiene clientes, y cada cliente recibe un espacio | Crear un espacio por cliente y decidir quién de la agencia trabaja en cada uno | **Sí**, un plan que cubre a sus clientes (o cada cliente paga: tú decides) |
| **Gente de un cliente** | Solo con agencias. Entra al espacio de su propio negocio. Nunca ve la agencia ni a los otros clientes | Trabajar en su propio espacio | A ti no. Le paga a la agencia, por fuera de Tenshi (salvo que `SUB_ACCOUNT_BILLING` sea `each`) |
| **El cliente de tu cliente** | **No tiene cuenta ni rol.** Visita el sitio web de una empresa y usa lo que la empresa pone ahí, como el chat para clientes | Preguntar; dejar su correo cuando la IA no puede responder | A ti no: es cliente de la empresa |

Cuatro reglas que aclaran casi cualquier duda:

1. **Nadie entra «como empresa».** Siempre entra una persona, con su correo. Después elige en qué empresa está trabajando.
2. **El plan y los datos son de la empresa, no de la persona.** Si una persona del equipo se va, el plan y el trabajo se quedan. (En el modelo `personal` no hay empresas: ahí la persona es dueña de los dos.)
3. **Un espacio de cliente es una empresa que pertenece a otra.** Por dentro tiene su gente, sus datos y sus roles. El cliente no es dueño de la agencia y no la ve.
4. **Un asiento es el lugar de una persona que puede entrar.** Compras 5 asientos y entran 5 personas. Una invitación pendiente también ocupa un asiento.

### Qué tipo de SaaS es el tuyo

| Tipo | Quién paga y quién lo usa | Ejemplos reales | Forma en Tenshi |
|---|---|---|---|
| **B2C** (a personas) | Una persona paga y lo usa | Spotify, Duolingo, Canva para una persona | `personal` |
| **B2B** (a empresas) | Una empresa paga; su equipo lo usa | Slack, Notion, HubSpot | `team` |
| **B2B para agencias** | Una agencia paga y atiende a sus clientes, que también entran | GoHighLevel | `agency` |
| **B2B2C** (a empresas y a sus clientes) | Una empresa paga; sus propios clientes usan una parte, sin cuenta | Shopify, Intercom, Calendly | `team` con el chat para clientes y webhooks |

Un ejemplo de B2B2C: un SaaS para restaurantes. El restaurante te paga (B2B); la gente que visita su sitio web le
pregunta al chat «¿tienen platos sin gluten?» (los clientes de tu cliente). Quién decide qué ve cada uno está en
[Quién decide qué](WHO-DECIDES-WHAT.md).

### Quién le paga a quién

```mermaid
flowchart LR
    T["Equipo de una empresa"] -.->|"no paga"| C["Empresa: su dueño"]
    C -->|"paga su propio plan"| S["Tú: el dueño del SaaS"]
    K["Cliente de la agencia"] -.->|"le paga a la agencia, fuera de Tenshi"| A["Agencia: su dueño"]
    A -->|"paga un plan que cubre a todos sus clientes"| S
    G["Cortesía: un socio, alguien que lo reseña"] -.->|"no paga, hasta que tú digas"| S
```

Una línea continua es dinero que Tenshi cobra por ti. Una línea de puntos, no.

### Por empresa o por agencia

| | Por empresa | Por agencia |
|---|---|---|
| Ejemplo real | Slack, Notion, GitHub | GoHighLevel |
| Quién paga | Cada empresa paga lo suyo | La agencia paga por todos sus clientes |
| La pantalla dice | «3 de 10 personas» | «2 de 3 espacios de cliente» (tiene 2, el plan permite 3) |
| Un ejemplo | Una empresa paga Pro. Una segunda empresa del mismo dueño paga su propio plan, o es gratis | Una agencia paga una vez el plan Agencia, y cubre a sus 3 clientes |

## 2. Los cinco modelos

Los interruptores son claves de `TENANCY` en `tenshi-config.json` ([todas las claves](CONFIGURATION.md#tenancy)). `MODE` pide reiniciar; los demás se aplican al momento. Apagar uno nunca borra datos.

| | Personal | Equipo | Equipo y una persona | Agencia | Marcas propias |
|---|---|---|---|---|---|
| `MODE` | `single` | `multi` | `multi` | `multi` | `multi` (o `single`) |
| De quién es el plan | De la persona | De la empresa | De la empresa | De la agencia, o de cada cliente | De la empresa |
| Varias personas trabajan juntas | No | Sí | Sí | Sí | Sí |
| El cliente final entra | No | No | No | **Sí** | No |
| Ejemplo real | Midjourney | Slack, GitHub | Notion, Canva | GoHighLevel | Mailchimp, Hootsuite |
| Cuánto trabajo da | El mínimo | Poco | Poco | Más | Poco, más tu tabla |

### 2.1 Personal

**Ejemplo real.** Midjourney, o el plan individual de Grammarly: una persona, una cuenta, una suscripción.

**En una frase.** Cada cuenta es una persona con su plan, sus datos y sus límites.

**Cómo funciona en Tenshi.** Es lo que viene por defecto. No hay empresas, invitaciones ni asientos, y esas rutas responden `404`. La suscripción, los créditos y las cuotas son del usuario.

```json
{ "TENANCY": { "MODE": "single" } }
```

**Los planes.** Límites de uso, por ejemplo `exports_per_month`, y créditos si cada acción te cuesta dinero. Aquí no existen los asientos.

| A favor | En contra |
|---|---|
| El más simple y el más barato de mantener | El día que un cliente pregunte «¿mi socia también puede usarlo?» hay que pasar a empresas (hay un comando para eso) |
| El cliente compra solo, en un minuto | Cada cliente paga poco: necesitas muchos |

**¿Es estándar?** Sí, en productos para una persona.

### 2.2 Equipo: una cuenta en muchas empresas

**Ejemplo real.** Slack, Notion, GitHub y Linear: entras una vez con tu correo y te mueves entre las empresas a las que perteneces.

**En una frase.** El cliente es una empresa; su dueño invita gente, le da roles y paga.

**Cómo funciona en Tenshi.** Una persona tiene **una** cuenta y puede estar en muchas empresas, con un rol distinto en cada una. Cada empresa tiene sus datos, su gente, su plan, sus límites y sus créditos. Tenshi filtra cada consulta por la empresa activa, así que una fila de otra empresa no existe para ti (`404`).

```json
{
  "MODULES": { "organizations": true, "billing": true, "payments": true },
  "TENANCY": {
    "MODE": "multi",
    "SIGNUP_CREATES_ORGANIZATION": true,
    "SEATS": true,
    "ORG_CUSTOM_ROLES": false
  }
}
```

| Interruptor | Por defecto | Cuándo cambiarlo |
|---|---|---|
| `SIGNUP_CREATES_ORGANIZATION` | `false` (el instalador escribe `true`) | `true`: después del registro, la web pide el nombre de la primera empresa |
| `USERS_CAN_CREATE_ORGANIZATIONS` | `true` | `false` en un producto solo por invitación: las empresas las creas tú |
| `MAX_OWNED_ORGANIZATIONS` | `5` | Cuántas empresas puede tener una persona. `0` = sin límite |
| `SEATS` | `true` | El límite `members` del plan cuenta las personas y las invitaciones pendientes. Necesita `billing` |
| `ORG_CUSTOM_ROLES` | `false` | `true`: cada empresa crea sus propios roles («Soporte», «Caja») |
| `ORG_BRANDING` | `"off"` | `"basic"`: el logo, el color y el nombre de la empresa. `"white_label"`: además oculta «powered by» |

**Los planes.** Los planes de ejemplo de una base nueva sirven para este modelo: Gratis (2 personas) y Pro (7.00 USD al mes, 10 personas, con la marca de la empresa). Renómbralos, cámbialos o haz los tuyos.

| A favor | En contra |
|---|---|
| Una empresa paga más que una persona y se queda más tiempo | Hay que explicar los roles y las invitaciones |
| Crece solo: cada cliente invita gente | La primera pantalla pide el nombre de una empresa: un paso más |

**¿Es estándar?** Sí. Es el modelo más común en software para empresas.

### 2.3 Equipo que también se vende a una persona

**Ejemplo real.** Notion y Canva: puedes usarlos solo, o pagar el plan de un equipo.

**En una frase.** Lo mismo que Equipo, con un plan más para una persona.

**Cómo funciona en Tenshi.** Una persona sola recibe una empresa de uno. Los interruptores son los mismos de 2.2. Lo único distinto es un plan con el límite `members: 1`:

```json
{ "code": "solo", "name": "Solo", "limits": { "members": 1 } }
```

Cuando esa persona quiere ayuda, sube al plan de equipo: los datos ya están en una empresa, así que no se mueve nada.

| A favor | En contra |
|---|---|
| Vendes a los dos sin hacer dos productos | Una persona sola ve palabras como «empresa» que no necesita. Se arregla con un buen nombre para ese plan y una primera pantalla sencilla |
| Pasar de una persona a un equipo es solo cambiar de plan | |

**¿Es estándar?** Sí. Y es más seguro que `personal` si ya sospechas que vendrán equipos.

### 2.4 Agencia con espacios de cliente

**Ejemplo real.** GoHighLevel: una agencia de mercadeo tiene una cuenta y, dentro, una subcuenta para cada cliente, con la marca de la agencia.

**En una frase.** Una empresa atiende a sus propios clientes y le da a cada uno un espacio, con su gente y sus datos aparte.

**Cómo funciona en Tenshi.** Sobre el modelo Equipo se enciende `SUB_ACCOUNTS`:

```json
{
  "TENANCY": {
    "MODE": "multi",
    "SIGNUP_CREATES_ORGANIZATION": true,
    "SEATS": true,
    "SUB_ACCOUNTS": true,
    "SUB_ACCOUNT_BILLING": "parent",
    "ORG_BRANDING": "white_label"
  }
}
```

- **Un espacio de cliente es una empresa completa**, con sus datos, su gente, sus roles y sus límites. Hay **un solo nivel**: un cliente no puede tener clientes.
- **El equipo de la agencia entra por reglas, no por copias.** «El rol administrador de la agencia entra a todos los clientes como administrador» es una regla. «El rol miembro entra solo a los clientes que tiene asignados» es otra. Sacas a la persona de la agencia y sale de todos los clientes en ese momento. Desde el primer cliente, el dueño de la agencia entra a todos (`AGENCY_OWNER_ACCESS`, `"all"` por defecto).
- **El equipo de la agencia no gasta asientos en los clientes.** Una persona de la agencia ocupa un asiento en la agencia y entra a sus clientes sin ocupar más.
- **La gente del cliente nunca ve la agencia**, ni a sus otros clientes.
- **Un cliente se puede entregar.** El cliente pasa a ser el dueño, empieza a pagar lo suyo (las tarjetas que la agencia guardó en él se quitan), y la agencia puede quedarse como colaboradora o salir.

| Interruptor | Por defecto | Cuándo cambiarlo |
|---|---|---|
| `SUB_ACCOUNTS` | `false` | `true` enciende el modelo |
| `SUB_ACCOUNT_BILLING` | `"parent"` | `"parent"`: la agencia paga por todos. `"each"`: cada cliente paga lo suyo. Queda fijo cuando se crea un espacio, así que un cambio solo alcanza a los siguientes |
| `SUB_ACCOUNT_CREDITS` | `"shared"` | Quién paga la IA de un cliente que paga la agencia. `"shared"`: los créditos de la agencia, que ve lo que usó cada cliente. `"own"`: cada cliente compra los suyos |
| `AGENCY_OWNER_ACCESS` | `"all"` | `"none"`: ni el dueño de la agencia entra hasta que alguien escriba la regla |
| `MAX_CLIENT_WORKSPACES` | `25` | Solo se lee con el módulo `billing` apagado. Con facturación decide el límite `client_workspaces` del plan |
| `ORG_BRANDING` | `"off"` | `"white_label"`: los clientes ven la marca de la agencia |
| `CUSTOM_DOMAINS` | `false` | `true`: la agencia abre la aplicación en un dominio suyo (`app.agencia.com`). También necesita `CUSTOM_DOMAIN_TARGET` y la característica `custom_domain` en el plan |

**Los planes.** Un plan necesita el límite `client_workspaces`. **Sin ese límite, el plan no permite ningún espacio de cliente**, en los dos modos de cobro. El plan de ejemplo Agencia cuesta 29.00 USD al mes y trae 10 personas, 3 espacios de cliente, la marca y la marca blanca. Solo se crea en una base de datos nueva que arranca con este modelo encendido: si lo enciendes después, crea tú el plan.

| A favor | En contra |
|---|---|
| Una agencia te trae muchos clientes con una sola venta | Hay más que explicar: agencia, cliente, equipo, reglas |
| La agencia revende tu producto con su propio nombre | Con `parent`, el cliente final es de la agencia, no tuyo |
| Una agencia no se va fácil: sus clientes trabajan ahí | Una cosa más que probar en tus funciones: la misma pantalla, dentro y fuera de un cliente |

**¿Es estándar?** Sí, en herramientas para agencias. Déjalo apagado en las demás.

**¿Cuál elijo, `parent` o `each`?** `parent`, salvo que tu cliente de verdad sea el cliente final y la agencia solo ayude. Si no lo sabes, `parent`: una agencia puede entregar un cliente después, y entonces ese cliente paga.

### 2.5 Una empresa con sus propias marcas

**Ejemplo real.** Mailchimp (un plan incluye una cantidad de audiencias) y Hootsuite (un plan incluye una cantidad de cuentas sociales). Las marcas, las audiencias o las cuentas son **datos de la empresa**, no empresas.

**En una frase.** Una empresa lleva muchas marcas, tiendas o proyectos, y nadie de ellos entra.

**Cómo funciona en Tenshi.** Es el modelo Equipo más una tabla tuya y un límite en el plan. No hace falta nada de la agencia.

1. Crea la tabla. `--tenant` hace que sea de la empresa activa, y `--plan-limit` cuenta cada marca contra el plan:

   ```bash
   npm run tenshi -- generate module Brand --tenant --plan-limit=brands '--fields=name:string!'
   ```

   En un spec es `"planLimit": "brands"` en la tabla. No hay nada que escribir a mano: el generador pone el límite en las dos rutas que crean marcas (una por una, y muchas a la vez), devuelve el lugar cuando se borra una marca, y agrega `brands` a los límites que puede tener un plan.

2. Dale un número al límite en cada plan, en Plataforma › Planes o en el archivo de tus planes: `{ "limits": { "members": 10, "brands": 5 } }`. **Un plan sin ese número no tiene límite.**
3. Si quieres otro nombre en la página de precios, cámbialo en `planLimits` de `BrandModule.ts`: el generador escribe el nombre en cada idioma que le diste.

**Qué cuenta.** Solo las marcas que se guardan. Una marca rechazada porque le falta un campo no gasta nada, y en una lista de cinco donde una está mal, cuentan cuatro. Una lista que no cabe se rechaza entera, así nadie se queda con la mitad.

**Cómo se comporta.** Un límite que no termina en `_per_day`, `_per_week` ni `_per_month` nunca vuelve a empezar de cero, que es lo que necesita una cantidad de marcas. Con 5 en el plan, la sexta marca se rechaza con `quota_exceeded` (`402` cuando existe un plan mejor, `429` cuando ninguno permite más), y `GET /me/usage` da los números para «4 de 5».

**Lo que Tenshi no hace por ti aquí.** No sabe qué es una marca. Cuando el plan baja, las marcas que ya no caben se quedan como están (solo se rechazan las nuevas): poner en pausa las que sobran es una regla de tu aplicación. Con los espacios de cliente, esa parte la hace Tenshi.

| A favor | En contra |
|---|---|
| Mucho más simple: una empresa, un cobro, una lista | El cliente no puede entrar a ver solo su marca |
| Tú decides qué es una marca | No hay gente, roles, aspecto ni registros aparte para cada una |

**¿Es estándar?** Sí. Es la forma más común cuando las marcas nunca entran.

**¿Cuál elijo, marcas o espacios de cliente?** Una sola pregunta: **¿alguien de esa marca va a entrar algún día?** No: una tabla. Sí: espacios de cliente.

## 3. Un ejemplo completo: una plataforma de redes sociales para agencias

Quieres hacer una plataforma para planear y publicar contenido. Tus clientes son agencias de mercadeo, y cada agencia lleva varias marcas. Así encajan las piezas:

| En tu producto | En Tenshi |
|---|---|
| El perfil principal: la agencia | Una empresa, con `SUB_ACCOUNTS` encendido |
| Cada marca que lleva | Un espacio de cliente: sus publicaciones, sus archivos y sus redes van aparte |
| El community manager | Una persona **de la agencia**, con un rol, que entra por regla. Con el alcance `assigned`, solo a las marcas que tiene asignadas |
| El dueño de la marca, que aprueba las publicaciones | Una persona invitada a ese espacio de cliente. Solo ve su marca |
| El plan | La agencia paga uno, por cantidad de marcas o por persona |
| Lo que escribes tú | Las publicaciones, el calendario, la conexión con cada red. Tenshi no las trae |

**El rol.** El super admin crea un rol «Community manager» una sola vez, para todas las agencias (`POST /roles`, marcado como uno que una empresa puede dar: `is_org_assignable`). O cada agencia crea el suyo, si enciendes `ORG_CUSTOM_ROLES`.

### Por cantidad de marcas

Tres planes, cada uno con su límite `client_workspaces`. Los números son un ejemplo, no una recomendación de precio:

| Plan | Al mes | Marcas | Personas de la agencia | Cada marca sale en |
|---|---|---|---|---|
| Inicio | 29.00 | 3 | 3 | 9.67 |
| Estudio | 79.00 | 10 | 10 | 7.90 |
| Escala | 199.00 | 30 | 25 | 6.63 |

```json
{ "code": "studio", "name": "Estudio", "limits": { "client_workspaces": 10, "members": 10 }, "features": ["branding", "white_label"] }
```

Una agencia con 8 marcas y 4 personas paga **79.00**. Al crear la marca número 11, la aplicación dice que el plan está lleno y ofrece Escala.

Con `parent`, cada marca toma sus límites del plan de la agencia: aquí, hasta 10 personas **del cliente** en cada una, aparte de las 10 de la agencia.

### Por persona

Un solo plan con precio por asiento, 15.00 USD por persona, y un límite alto de marcas:

- La misma agencia, 4 personas: `15.00 × 4 = 60.00`, con 8 marcas o con 25.
- Contrata a 2 personas más cuando han pasado 15 de los 30 días: paga `15.00 × 2 × 15 / 30 = 15.00` ahora, y `15.00 × 6 = 90.00` desde el mes siguiente.

El plan igual necesita `client_workspaces` (un número alto): sin él no se puede crear ninguna marca.

### Cuál elijo aquí

| Si... | Elige |
|---|---|
| Lo que te cuesta dinero son las marcas (más publicaciones, más archivos, más conexiones) | **Por cantidad de marcas.** El precio crece con tu costo |
| Las agencias tienen mucha gente y pocas marcas | **Por persona** |
| Todavía no lo sabes | **Por cantidad de marcas.** Es más fácil de explicar, y una agencia sabe qué plan necesita con solo contar sus clientes |

**Un precio fijo por cada marca («5.00 por cada una que agregues») no existe** en Tenshi: un precio es de un plan o de un asiento. Los planes por niveles hacen el mismo trabajo.

### La alternativa simple

Si las marcas nunca entran, no uses espacios de cliente. Usa [una empresa con sus propias marcas](#25-una-empresa-con-sus-propias-marcas): los mismos tres planes con un límite `brands`, y la mitad del trabajo. La pregunta es la misma: ¿el dueño de la marca va a entrar a aprobar publicaciones? Si la respuesta es «le mando un enlace», con una tabla alcanza.

## 4. Cómo cobrar

Los planes y los precios se crean en la base de datos, con las pantallas de la plataforma o con la API: cambiar un precio no es publicar una versión nueva. Un precio que alguien ya paga nunca se edita: se archiva y se crea otro, y quien lo tenía lo conserva. El detalle está en [Facturación](modules/billing.md).

### 4.1 Por empresa o por agencia

| Si... | Elige |
|---|---|
| Cada cliente trabaja para sí mismo | **Por empresa** (lo normal en `multi`) |
| Un cliente atiende a otros y quiere una sola factura | **Por agencia**: `SUB_ACCOUNT_BILLING: "parent"` |
| Hay agencias, pero cada cliente te tiene que pagar a ti | `SUB_ACCOUNT_BILLING: "each"` |

Una persona con tres empresas paga tres planes: uno por empresa, como en Slack. Un plan para «todas mis empresas» es el modelo de agencia.

### 4.2 Planes por niveles o por asiento

**Por niveles**: Gratis, Pro, Negocio, cada uno con sus límites. **Por asiento**: un precio por cada persona.

*Un ejemplo por asiento.* El plan cuesta 7.00 USD por persona al mes.

| Cuándo | Qué pasa | Qué se cobra |
|---|---|---|
| Día 1 | 5 asientos | `7.00 × 5 = 35.00` |
| Día 11 (usados 10 de 30 días) | 3 asientos más | Solo los días que faltan: `7.00 × 3 × 20 / 30 = 14.00` |
| Día 20 | Baja a 6 | Nada. Los 8 se quedan hasta el final del mes |
| Mes siguiente | 6 asientos | `7.00 × 6 = 42.00` |

| Si... | Elige |
|---|---|
| Tus clientes son pequeños y quieres un precio que se entienda de un vistazo | **Por niveles** |
| Cada persona nueva le saca provecho (un CRM, una mesa de ayuda, un gestor de proyectos) | **Por asiento** |
| Lo que te cuesta dinero es el uso (archivos, IA, mensajes) | **Por niveles**, con cuotas o créditos |
| Todavía no lo sabes | **Por niveles**. Agrega el plan por asiento cuando te pidan «una persona más» |

El cobro por asiento solo existe en `multi` con `SEATS` encendido, y los planes de ejemplo no lo usan: creas el precio con `per_seat: true` ([Facturación 3.12](modules/billing.md#312-cobro-por-asiento)). **¿Es estándar?** Los dos lo son. GitHub, Slack, Notion y Google Workspace cobran por asiento.

### 4.3 Un límite del plan o créditos

| | Límite del plan (cuota) | Créditos |
|---|---|---|
| El cliente lee | «100 exportaciones al mes» | «Escribir la descripción de un producto: cuesta 5 créditos y tienes 40» |
| Cómo se escribe | `--plan-limit` en el generador, o `requireQuota("exports_per_month", 1)` en una ruta tuya | `declareCreditAction` una vez, y `spendCredits("product_description")` en la ruta |
| Cuando se acaba | Vuelve a empezar el mes siguiente, o el cliente sube de plan | El cliente compra un paquete, o espera los créditos del período siguiente |
| Módulo | `billing` | `credits` (**apagado por defecto**) |
| Sirve para | Acciones que te cuestan poco o nada | Acciones que te cuestan dinero cada vez: IA, SMS, una búsqueda de datos |

*Un ejemplo con créditos.* Generar una imagen cuesta 5 créditos. El plan da 300 al mes: 60 imágenes. Quien necesita más compra un paquete de 500: 100 imágenes más. Una imagen que falla no cuesta nada: los créditos se apartan antes del trabajo y se devuelven si falla. Los créditos del plan vencen con el período (salvo que enciendas `CREDITS.ROLLOVER`); los comprados se quedan. El precio de cada acción lo cambias desde la plataforma, sin tocar el código ([Créditos](modules/credits.md)).

**¿Es estándar?** Los dos lo son, y muchas veces van juntos. OpenAI vende créditos prepagados para su API, y Midjourney da una cantidad de uso en cada plan.

### 4.4 Plan gratis o prueba gratis

| | Plan gratis | Prueba gratis |
|---|---|---|
| Qué es | Un plan a 0 que no termina, con límites pequeños | El plan de pago, completo, durante unos días |
| En Tenshi | El plan por defecto (el de ejemplo es Gratis). Ahí está quien no tiene suscripción | `trial_days` en el precio. Los precios de ejemplo traen **0** días |
| Ejemplo real | Slack, Notion, GitHub | Shopify |
| Sirve para | Productos que se pasan de una persona a otra | Productos cuyo valor se ve en pocos días |
| El riesgo | Gente que se queda gratis para siempre, y te cuesta | Gente que olvidó que la tenía |

**¿Cuál elijo?** Si un cliente gratis te cuesta casi nada y trae a otros, plan gratis. Si cada cliente te cuesta dinero desde el primer día (IA, personas que lo atienden), prueba. Pueden ir juntos: termina la prueba de Pro y la persona queda en Gratis sin perder nada.

La prueba se da **una vez por dueño** (`PLANS.TRIAL_PER_OWNER_ACCOUNT`, `true`): abrir una segunda empresa no da otra.

### 4.5 La tarjeta al inicio o al final de la prueba

`PLANS.TRIAL_PAYMENT_METHOD`:

| | `"end"` (por defecto) | `"start"` |
|---|---|---|
| La persona | Prueba sin dar una tarjeta | Da la tarjeta primero. No se cobra nada hasta que termina la prueba |
| Tú consigues | Más gente que prueba | Menos gente que prueba, y se queda una parte mayor |
| Elígelo cuando | El producto es nuevo y quieres aprender | Una prueba te cuesta dinero, o recibes muchas cuentas falsas |

### 4.6 Regalarlo: un plan de cortesía o un cupón

| | Plan de cortesía | Cupón |
|---|---|---|
| Qué es | Un plan completo sin pagar, que da la plataforma | Un descuento que el cliente escribe |
| Cuánto dura | Para siempre, hasta una fecha o un período | Un cobro, varios o siempre |
| Para | Un socio, alguien que te reseña, tu propia empresa, un cliente al que le debes algo | Una campaña, el primer mes a mitad de precio, un precio especial para un cliente |
| En las métricas | Se cuenta aparte. Nunca está en los ingresos | Los ingresos ya llevan el descuento |

*Un ejemplo.* Le das Pro a un socio para siempre: nunca se cobra, nunca falla y no le llegan recordatorios de pago. Si un día compra un plan, la compra toma su lugar. Para darle un **precio especial** a un cliente, crea un cupón de un solo uso: un plan que no es público no se puede comprar.

### 4.7 Por mes, por año, prepagado o de por vida

| Tipo de precio | Qué es | Elígelo cuando |
|---|---|---|
| `recurring` | Se renueva cada día, semana, mes o año, o cada varios meses | Casi siempre. Un precio de 6 o 12 meses con descuento te da el dinero antes |
| `prepaid` | Se paga por unos períodos y no se renueva solo | El cliente paga por transferencia, o no quiere cobros automáticos |
| `lifetime` | Un solo pago, para siempre | Una oferta de lanzamiento. Con cuidado: ese cliente te cuesta dinero todos los años. No puede ser por asiento |

**¿Un descuento para quien paga más meses, o un cupón?** Para quien paga 6 meses o un año de una vez, haz otro precio del mismo plan con el total ya rebajado: todos lo ven, y se renueva igual. En la web escribes el porcentaje y el precio se hace solo. Un cupón es un código, para una campaña o para un cliente ([Cobros](modules/billing.md#3-cómo-funciona-por-dentro)).

*Un ejemplo.* Pro cuesta 10.00 al mes. Un año con 20 % menos es un precio de 96.00 al año, y la página de precios dice «Ahorra 20 %, 8.00 al mes».

**Cómo te pagan.** Stripe, PayPal, Tilopay, o a mano: transferencia bancaria o SINPE Móvil, donde el cliente sube el comprobante y una persona de tu equipo lo aprueba. El módulo `payments` está apagado hasta que lo enciendes, y el proveedor `fake` es solo para desarrollar ([Pagos](modules/payments.md)).

### 4.8 Cómo cobrar la IA

La IA es lo único que te cuesta plata cada vez que alguien la usa. Tenshi la mide en créditos, como GitHub Copilot o Cursor: cada plan trae unos créditos al mes, y cada modelo gasta distinto (un modelo local casi nada, uno grande de pago más).

- **Dos niveles.** La «IA estándar» responde con el modelo barato o el local; la «IA avanzada», con uno más grande, solo en los planes pagos. El cliente compra un nivel, nunca un modelo: puedes cambiar el modelo después.
- **Qué trae el plan.** Los créditos del mes, el nivel y las piezas que decidas guardar para los planes pagos (agentes, «Completar con IA», compartir). Un plan gratis chatea; Pro además automatiza.
- **Cuando se acaban los créditos.** Un paquete (siempre), un paquete que se compra solo cuando quedan pocos, o «usar ahora y pagar a fin de mes» con un tope. Sin ninguno, la IA espera al mes siguiente.
- **Un cliente gratis que compra un paquete.** De fábrica, los créditos que compró pueden usar los modelos de pago, y solo esos créditos los pagan: los créditos gratis del plan siguen usando solo el modelo gratis. Así un cliente gratis nunca te cuesta plata, y el que quiere más lo paga sin cambiar de plan. Lo puedes apagar: entonces un plan gratis se queda en el modelo gratis.
- **Nunca a pérdida.** Tenshi pausa un modelo cuyo precio ya no te deja margen, y no te deja guardar un plan cuya IA podría costar más de lo que cobra. Mira **un mes**: un año de 290.00 que da sus créditos cada mes tiene 24.16 para cada uno, así que un descuento demasiado grande se rechaza.
- **Pon los créditos en lo que hace un modelo, no en los archivos.** «Escribir la descripción de un producto» cuesta créditos porque un modelo trabaja cada vez. Una exportación a PDF o Excel la escribe el código y no te cuesta nada: limítala con una cuota del plan (4.3), si la quieres limitar.

| ¿Cuál elijo? | Elige | Ejemplo |
|---|---|---|
| Estás empezando | Créditos incluidos en cada plan, más paquetes | Una herramienta para escribir: Free con 200 créditos, Pro con 5 000, paquetes de 500 |
| Tus clientes son empresas con tarjeta guardada | Suma «pagar a fin de mes» con tope | Una agencia que no quiere que la IA se corte en medio de una campaña |
| No quieres clientes gratis en los modelos de pago, nunca | Apaga los paquetes con plan gratis | Los modelos de pago piden un contrato con cada cliente |

La skill `tenshi-ai-setup` pregunta todo esto de a una pregunta, y el detalle está en [IA y agentes](modules/ai-and-agents.md) y [Créditos](modules/credits.md).

## 5. Qué se puede y qué no

### Se puede

| Quieres | Cómo |
|---|---|
| Una persona en varias empresas, con un rol distinto en cada una | El modelo Equipo, sin nada más |
| Que las empresas las crees solo tú | `USERS_CAN_CREATE_ORGANIZATIONS: false` |
| Que cada empresa haga sus propios roles | `ORG_CUSTOM_ROLES: true` |
| El logo y el color de cada empresa | `ORG_BRANDING: "basic"` y la característica `branding` en el plan |
| Una agencia con su propio nombre, sin el tuyo | `ORG_BRANDING: "white_label"` y la característica `white_label` |
| La aplicación en el dominio del cliente (`app.agency.com`) | `CUSTOM_DOMAINS`, `CUSTOM_DOMAIN_TARGET` y la característica `custom_domain`. El cliente crea dos registros de DNS y pulsa «Verificar» ([Multi-tenant 3.9](modules/multi-tenant.md#39-dominio-propio)) |
| Los nombres de tus planes, paquetes y acciones en cada idioma | `translations`, en cada uno ([Idiomas](modules/i18n.md#tus-planes-paquetes-y-acciones-en-varios-idiomas)) |
| Los avisos del sistema con tus palabras, por idioma, y volver al original | [Notificaciones](modules/notifications-and-email.md#los-avisos-del-sistema-con-tu-propio-texto) |
| Precios en varias monedas | Un precio por cada moneda. Un cambio de plan es solo entre precios de la misma |
| Mirar lo que ve un cliente, para ayudarle | «Entrar como soporte»: solo lectura por defecto, con un motivo, y la empresa ve quién entró |
| Usar la IA ahora y pagar a fin de mes | `CREDITS.OVERAGE.ENABLED: true` (apagado por defecto) y la característica `credits_overage` en el plan. Cada cliente la enciende y elige un tope ([Créditos de IA](modules/credits.md)). El riesgo de ese tope es tuyo: si la tarjeta falla, la IA de ese cliente se detiene hasta que pague |
| Dar planes, reembolsar, suspender una empresa | Las pantallas de la plataforma, con el registro de quién lo hizo |

### No se puede, y por qué

| Quieres | Por qué no | Qué hacer |
|---|---|---|
| **Cobrar al final del mes por algo que no es la IA** (mensajes enviados, almacenamiento, horas) | Tenshi solo lo hace con los créditos de IA, donde sabe cuánto costó cada uso y se detiene en un tope | Una cuota del plan (4.3), o una acción que gasta créditos prepagados |
| **Un mercado** donde otros venden y tú les pagas su parte | Hace falta la identidad de cada vendedor, repartir el dinero y sus impuestos. Es otro producto | Un servicio especializado, como Stripe Connect, en tu propio código |
| **Una tienda**: catálogo de productos, inventario y carrito | Cada aplicación vende cosas distintas | Tenshi cobra planes, asientos y paquetes de créditos. Un cobro único de otra cosa es código tuyo sobre el módulo `payments` |
| **Un super admin para varios productos SaaS** | Cada SaaS es una instalación con su propia base de datos: más simple y más seguro | Una instalación por producto. Si quieres revender el mismo con otras marcas, usa la agencia con marca blanca |
| **Un precio por cada espacio de cliente** | Un precio es de un plan o de un asiento | Planes por niveles con `client_workspaces` |
| **Una agencia dentro de otra agencia** | Un solo nivel: con dos, nadie sabría quién paga ni quién ve qué | Una agencia por cada revendedor |
| **Enviar correos desde el dominio del cliente** | Cada cliente tendría que probar su dominio en tu servicio de correo | El nombre del remitente es el de la empresa. La dirección es la tuya |
| **El dominio principal del cliente** (`agency.com`) | Las reglas del DNS no lo permiten con este registro | Un subdominio (`app.agency.com`) |
| **Entrada corporativa (SAML) y cuentas creadas por el directorio del cliente (SCIM)** | Solo lo piden empresas grandes, y cada una lo configura distinto | Existe la entrada con Google, GitHub y LinkedIn (módulo `oauth`, apagado por defecto), y puedes agregar un proveedor que hable OpenID Connect |
| **Calcular los impuestos o emitir la factura electrónica de un país** | Cada país tiene sus reglas | El recibo es un PDF numerado con tus datos fiscales y los del cliente. Para la factura oficial, conecta el servicio de tu país |
| **Árabe, hebreo y otros idiomas que se escriben de derecha a izquierda** | Los correos y los recibos en PDF no están listos para ellos | Los cinco idiomas de Tenshi, u otro que se escriba de izquierda a derecha |

## 6. Cambiar de modelo después

| De | A | Cómo | Qué pierdes |
|---|---|---|---|
| Personal | Equipo, una empresa para cada cliente | `npm run tenancy:to-multi -- --strategy=per-user`, después `MODE: "multi"` y reiniciar | Nada: el plan, los créditos y los datos pasan a la empresa de cada cliente |
| Personal (una herramienta interna) | Equipo, todos en una empresa | Lo mismo, con `--strategy=shared` | Nada |
| Equipo | Agencia | `SUB_ACCOUNTS: true`, y un plan con `client_workspaces` | Nada. Las empresas que tenías quedan como estaban |
| Agencia | Equipo | `SUB_ACCOUNTS: false` | Ningún dato, pero el equipo de la agencia deja de entrar a sus clientes y esas rutas responden `404`. Si lo enciendes otra vez, todo vuelve |
| Equipo | Personal | `npm run tenancy:to-single` | Solo se puede con **una** empresa. Con más, el comando se niega |
| Planes por niveles | Por asiento | Crea el precio nuevo | Nada: quien estaba en un plan se queda en él hasta que cambie |

Mira primero con `npm run tenancy:status`: no cambia nada. El proceso completo, con la copia de respaldo, está en [Elige la forma de tu producto](PRODUCT-SHAPES.md#9-cambiar-la-forma-después).

## 7. Dónde leer más

- [Qué puedes construir con Tenshi](WHAT-YOU-CAN-BUILD.md): lo mismo, para quien decide el negocio.
- [Elige la forma de tu producto](PRODUCT-SHAPES.md): el instalador, sus opciones y qué muestra la web en cada forma.
- [Multi-tenant](modules/multi-tenant.md): empresas, [agencias](modules/multi-tenant.md#37-agencias-espacios-de-cliente), [marca](modules/multi-tenant.md#36-marca-y-marca-blanca), [dominio propio](modules/multi-tenant.md#39-dominio-propio).
- [Facturación](modules/billing.md): planes, [asientos](modules/billing.md#312-cobro-por-asiento), [cuando el plan no alcanza](modules/billing.md#310-cuando-lo-que-tienes-no-cabe-en-el-plan), [planes de cortesía](modules/billing.md#311-planes-de-cortesía-y-los-correos-de-cobro).
- [Créditos](modules/credits.md) y [Pagos](modules/payments.md).
- [Roles y permisos](modules/roles-and-permissions.md): qué puede hacer cada persona.
- [Configuración](CONFIGURATION.md#tenancy): cada clave, con su valor por defecto.
