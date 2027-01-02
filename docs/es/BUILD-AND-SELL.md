# Arma tu SaaS y véndelo: de cero a la primera venta

> English: [original](../en/BUILD-AND-SELL.md)
> **Nivel:** principiante  ·  **Tiempo de lectura:** 45 min

Tienes una idea y la quieres vender. Esta guía dice **qué opciones elegir para tu caso**, en qué orden hacer el trabajo, qué hace el dueño de la plataforma el primer día y qué revisar antes de cobrar dinero de verdad.

Decide y ordena. No repite las otras guías: cada paso te lleva a la que tiene el detalle.

> **Si eres un agente de IA** y la persona pregunta «¿cómo armo un SaaS de X con Tenshi?», «¿qué configuración necesito?», «¿qué planes ofrezco?» o «¿cómo lo vendo?»: haz las cuatro preguntas de la [sección 1](#1-cuatro-preguntas-deciden-casi-todo) (solo las que no haya respondido), recomienda **una** configuración con su porqué y el producto conocido al que se parece ([sección 3](#3-elige-la-forma)), a partir del ejemplo más parecido de la [sección 4](#4-cuatro-ejemplos-completos), y sigue el orden de la [sección 2](#2-el-orden-del-trabajo). La skill `tenshi-advisor` (`.claude/skills/tenshi-advisor/SKILL.md`) hace justo esto.

**Los bloques que empiezan con «Ejemplo, como...»** muestran un producto conocido que ya tomó esa misma decisión: qué hace, por qué le funciona y cómo tenerlo en Tenshi. Ninguno usa Tenshi. Cada dato sale del sitio de esa empresa, en diciembre de 2026, y puede cambiar: abre el enlace.

## Contenido

- [1. Cuatro preguntas deciden casi todo](#1-cuatro-preguntas-deciden-casi-todo)
- [2. El orden del trabajo](#2-el-orden-del-trabajo)
- [3. Elige la forma](#3-elige-la-forma)
- [4. Cuatro ejemplos completos](#4-cuatro-ejemplos-completos)
- [5. El super admin](#5-el-super-admin)
- [6. Planes y precios](#6-planes-y-precios)
- [7. Cobrar](#7-cobrar)
- [8. La IA, sin perder dinero](#8-la-ia-sin-perder-dinero)
- [9. Los idiomas](#9-los-idiomas)
- [10. Salir a producción: la lista](#10-salir-a-producción-la-lista)
- [11. Después del lanzamiento](#11-después-del-lanzamiento)
- [12. Dónde leer más](#12-dónde-leer-más)

## 1. Cuatro preguntas deciden casi todo

| # | Pregunta | Qué decide |
|---|---|---|
| 1 | **¿Quién compra?** Una persona, una empresa con su equipo, o una agencia cuyos clientes también entran | La forma ([sección 3](#3-elige-la-forma)) |
| 2 | **¿Qué crece cuando un cliente crece?** Proyectos, personas, clientes, facturas al mes | El límite que separa un plan del siguiente ([sección 6](#6-planes-y-precios)) |
| 3 | **¿Usa IA?** Y si cada uso te cuesta dinero | Los créditos y los modelos ([sección 8](#8-la-ia-sin-perder-dinero)) |
| 4 | **¿En qué país está registrado tu negocio, y cómo pagan tus clientes?** | El proveedor de pagos ([sección 7](#7-cobrar)) |

**Ejemplo: así las responden productos conocidos.**

| # | Tres respuestas distintas |
|---|---|
| 1 | [Habitify](https://habitify.me/pricing): una persona. [Slack](https://slack.com/help/articles/218915077-Slacks-Fair-Billing-Policy): una empresa con su equipo. [HighLevel](https://www.gohighlevel.com/pricing): una agencia, y sus clientes también entran |
| 2 | Slack: las personas. [Metricool](https://metricool.com/pricing/): las marcas. [Alegra](https://www.alegra.com/costarica/precios/) en Costa Rica: las facturas de cada mes |
| 3 | [GitHub Copilot](https://docs.github.com/en/copilot/concepts/billing-and-usage/individuals/billing): sí, y cada plan trae créditos. [DuckDuckGo](https://duckduckgo.com/duckduckgo-help-pages/duckai): sí, modelos pequeños para todos y los grandes para quien se suscribe. [Mullvad](https://mullvad.net/en/pricing), una VPN: no, solo vende tiempo |
| 4 | [Freshdesk](https://www.freshworks.com/freshdesk/pricing/): solo con tarjeta. [Slack](https://slack.com/help/articles/360002038947-Supported-payment-methods): con tarjeta, y los clientes grandes que pagan el año, por factura. Mullvad: tarjeta, PayPal, transferencia y hasta efectivo |

**Por qué les funciona.** Cada uno cobra por algo que su cliente ya cuenta. Nadie tiene que preguntar qué plan necesita.

**¿Todavía no lo sabes?** Empieza con esto. Es lo más pequeño que se puede vender, y nada de ello se tira después:

- La forma `personal`, o `team` si tu cliente es claramente una empresa.
- Dos planes: Gratis con un límite pequeño, y uno de pago por mes y por año.
- Una prueba de 14 días que no pide tarjeta.
- Stripe si funciona en tu país. Si no, PayPal, o una transferencia que apruebas a mano.
- Sin IA, o con un modelo local que no cuesta nada.

## 2. El orden del trabajo

Cada paso tiene una skill que pregunta y escribe por ti, y un comando que hace lo mismo sin un agente.

| Paso | Qué haces | Skill | Comando | Está listo cuando |
|---|---|---|---|---|
| 1 | Instalar, y crear el super admin | `tenshi-new` (también descarga el backend y la web) o `tenshi-init` (en un clon) | `npm run tenshi init` | `GET /health` responde e inicias sesión |
| 2 | Elegir la forma (la pregunta el instalador) | `tenshi-saas-shape` | `npm run tenshi config set` | Puedes decir quién entra y quién paga |
| 3 | Construir lo que hace distinto a tu producto, y cobrar su límite | `tenshi-feature` | `npm run tenshi generate` | El plan gratis se detiene en su límite |
| 4 | Planes, precios, cupones y paquetes | `tenshi-billing-setup` | `npm run tenshi plans -- apply --file=plans.json` | La página de precios los muestra |
| 5 | El proveedor de pagos, con claves de prueba | `tenshi-payments-setup` | `npm run tenshi config set` | Una compra de prueba termina con un recibo |
| 6 | La IA, si la usas | `tenshi-ai-setup` | `npm run tenshi config set` | `GET /ai/margins` no muestra nada bloqueado |
| 7 | Los idiomas de tus clientes | `tenshi-languages` | `npm run tenshi config set` | Los correos llegan en el idioma de cada persona |
| 8 | Prender o apagar un módulo, cuando lo necesites | `tenshi-module` | `npm run tenshi module status` | |
| 9 | La página de inicio, si le vendes a gente que no te conoce | `tenshi-frontend-landing` (de la web) | `npx tsx scripts/tf.ts landing` (en la web) | Un visitante entiende qué vendes y encuentra el botón |
| 10 | Revisar todo | `tenshi-verify` | `npm run tenshi config check` | No hay problemas |
| 11 | Salir a producción | | [sección 10](#10-salir-a-producción-la-lista) | Compras tu propio plan con una tarjeta de verdad, y lo reembolsas |

**Los mismos once pasos en un ejemplo.** *Tukan Desk* es inventado para esta guía: una mesa de ayuda donde las empresas pequeñas contestan los mensajes de sus clientes. Es la configuración de [4.2](#42-una-herramienta-para-empresas-con-ia).

| Paso | En Tukan Desk |
|---|---|
| 1 | El dueño lo instala en su computadora e inicia sesión como super admin |
| 2 | La forma es `team`: paga una clínica dental, y entran sus tres recepcionistas |
| 3 | Se construye la bandeja de mensajes. Cada proyecto es una bandeja, y en Gratis se rechaza la tercera |
| 4 | Gratis, Team (29.00) y Business (79.00), por mes y por año, y un paquete de 1,000 créditos |
| 5 | Stripe con claves de prueba: una clínica de mentira compra Team, y llega su recibo |
| 6 | La IA redacta el borrador de cada respuesta: un modelo barato en Team, y uno más grande en Business con su propia tarifa |
| 7 | Inglés y español: una clínica de México recibe sus correos en español |
| 8 | Se prende el módulo `oauth`, para que la gente entre con Google |
| 9 | Una página del tipo «crean su cuenta»: la bandeja dibujada, los tres planes y cuatro preguntas |
| 10 | La revisión encuentra una dirección sin `https`. El dueño la corrige y la corre otra vez |
| 11 | El dueño compra Team con una tarjeta de verdad, lo reembolsa y les manda el enlace a cinco clínicas |

> **Ejemplo, como Buffer.** Antes de tener un producto, su fundador publicó una página con la idea y otra con los planes, para ver si alguien elegía uno. Después lo construyó, y el primer cliente pagó cuatro días después del lanzamiento ([la historia](https://buffer.com/resources/idea-to-paying-customers-in-7-weeks-how-we-did-it/)). Funciona porque sabes si la gente pagaría antes de construirlo todo. En Tenshi: haz los pasos 1, 2, 4 y 9 con una página de inicio del tipo «lista de espera», mira quién deja su correo ([Plataforma › Contactos](modules/leads.md)) y después construye el paso 3.

Las pantallas (la página de precios, el pago, la zona de la plataforma) son de **Tenshi Frontend**, otro repositorio con sus propias skills. Lee los planes, los proveedores y los idiomas del backend, así que un cambio aquí se ve allá.

Todo `npm run tenshi config set` y todo `plans -- apply` acepta `--dry-run`: muestra qué cambiaría y no escribe nada. Úsalo primero, siempre. En Windows, corre los comandos de esta guía en Git Bash: PowerShell les quita las comillas a los valores y parte las listas.

## 3. Elige la forma

La forma dice de quién es la cuenta y quién paga. Es la elección más importante, y la puedes cambiar después sin perder datos ([cómo](PRODUCT-SHAPES.md#9-cambiar-la-forma-después)).

| Tu SaaS es así | Elige | Qué enciende |
|---|---|---|
| Una persona lo usa y paga sola: un registro de hábitos, una aplicación de notas, un curso | `personal` | `TENANCY.MODE=single` |
| Paga una empresa y su equipo trabaja junto: un CRM, una mesa de ayuda, un gestor de proyectos | `team` | `TENANCY.MODE=multi`, `TENANCY.SIGNUP_CREATES_ORGANIZATION=true`, `TENANCY.SEATS=true` |
| Lo mismo, y también lo compra una persona sola: facturas para independientes y para tiendas | `team-solo` | Lo mismo que `team`, y un plan con el límite `members: 1` |
| Tu cliente atiende a otros clientes, y **esos clientes entran** a un espacio propio | `agency` | Lo mismo que `team`, con `TENANCY.SUB_ACCOUNTS=true` |
| Tu cliente lleva muchas marcas o tiendas, y nadie de ellas entra | `team`, y una tabla tuya | El límite `brands` del plan: el generador lo escribe con `--plan-limit=brands` |
| Una herramienta para tu propia empresa: no se vende nada | `personal` | El atajo `basic` del instalador, sin planes ni pagos |

**¿Cuál elijo?** La más sencilla que alcance para tus primeros diez clientes. Entre `agency` y una tabla de marcas hay una sola pregunta: ¿alguien de esa marca entra? Si no, la tabla es la mitad del trabajo.

Los productos reales de cada forma, con lo bueno y lo malo de cada una, están en [Modelos de SaaS](SAAS-MODELS.md#2-los-cinco-modelos).

### 3.1 Una persona: `personal`

> **Ejemplo, como Midjourney.** Una persona hace imágenes con IA.
>
> - **Quién paga y quién entra:** la misma persona, con una suscripción.
> - **Dentro de la cuenta:** sus imágenes y el tiempo de uso del mes.
> - **Cómo cobra:** por mes, o por año con un 20 % menos ([planes](https://docs.midjourney.com/hc/en-us/articles/27870484040333-Comparing-Midjourney-Plans)). Cada plan trae una cantidad de tiempo rápido. Si se le acaba, [compra más horas](https://docs.midjourney.com/hc/en-us/articles/33570952624141-Purchasing-Extra-Fast-Time).
> - **Por qué le sirve esa forma:** nadie comparte el trabajo, así que no hay a quién invitar ni nada que explicar.
> - **En Tenshi:** la forma `personal`, un precio por mes y otro por año, créditos en el plan y un paquete.

### 3.2 Una empresa y su equipo: `team`

> **Ejemplo, como Slack.** La gente de una empresa conversa entre sí.
>
> - **Quién paga y quién entra:** paga la empresa, y cada trabajador entra con su propio correo.
> - **Dentro de la cuenta:** los canales, los mensajes y los archivos de esa empresa.
> - **Cómo cobra:** por cada persona que lo usa. Quien llega a mitad del mes paga solo los días que quedan ([cómo las cuenta](https://slack.com/help/articles/218915077-Slacks-Fair-Billing-Policy)).
> - **Por qué le sirve esa forma:** el trabajo es de la empresa. Una persona se va, y los mensajes se quedan.
> - **En Tenshi:** la forma `team` y un precio con `"per_seat": true`, que cobra los días que quedan de la misma manera. Una diferencia: Slack da un crédito por quien deja de usarlo, y en Tenshi la empresa misma baja sus asientos.

> **Ejemplo, como Basecamp.** La misma forma, cobrada por tamaño: cada paquete trae una cantidad de personas y de proyectos, y no hay un precio por persona ([paquetes](https://basecamp.com/pricing)). Funciona porque el cliente sabe cuánto va a pagar antes de que llegue el cobro. En Tenshi: los límites `members` y `projects` en cada plan, como en [4.2](#42-una-herramienta-para-empresas-con-ia).

### 3.3 Un equipo, y también una persona sola: `team-solo`

> **Ejemplo, como Canva.** La gente diseña sola o con su equipo.
>
> - **Quién paga y quién entra:** en Canva Pro, una persona. En Canva Business, un equipo, y cada quien con su propia cuenta.
> - **Dentro de la cuenta:** los diseños, y los colores y logos de la marca.
> - **Cómo cobra:** un plan gratis, un precio para una persona y un precio por cada persona de un equipo ([los planes comparados](https://www.canva.com/learn/canva-pro-vs-canva-enterprise/)).
> - **Por qué le sirve esa forma:** alguien empieza solo y después lo lleva a su trabajo. Les vendes a los dos con un solo producto.
> - **En Tenshi:** la forma `team-solo`, con un plan que tiene `members: 1` y otro para el equipo. Cuando esa persona quiere ayuda, solo cambia de plan: sus datos no se mueven.

### 3.4 Una cuenta con muchas empresas dentro: `agency`, o `team` con una tabla

Es el cliente que paga **una sola cuenta y tiene muchas empresas o marcas dentro**: una agencia con sus clientes, un contador con los negocios que lleva, una persona con cuatro tiendas. Los productos conocidos responden distinto a dos preguntas: si el cliente entra, y qué se cobra.

| Producto | Qué vive dentro de la cuenta | ¿El cliente entra? | Qué cobra | En Tenshi |
|---|---|---|---|---|
| [HighLevel](https://www.gohighlevel.com/pricing) | Una subcuenta para cada cliente | Sí, solo a la suya | Una cantidad en el plan: tres en el primero, sin límite en los más grandes | `agency`, con el límite `client_workspaces` |
| [AgencyAnalytics](https://agencyanalytics.com/pricing) | Los informes de cada cliente | Sí, a un portal con la marca de la agencia | **Cada cliente**, todos los meses. Las personas no se cobran | `agency`, con planes por cantidad de clientes |
| [QuickBooks Online](https://quickbooks.intuit.com/learn-support/en-us/help-article/payroll-subscriptions/add-clients-quickbooks-online-accountant/L6OvGOw2L_US_en_US), para contadores | La contabilidad de cada negocio | Sí, cada negocio a la suya | El contador paga por el cliente, o el cliente paga la suya | `agency`, con `TENANCY.SUB_ACCOUNT_BILLING` en `parent` o en `each` |
| [Metricool](https://metricool.com/pricing/) | Una marca con sus redes sociales | Solo si lo invitan, con el [rol Cliente](https://help.metricool.com/roles-and-permissions-in-metricool-rhljq) de los planes más grandes | Una cantidad en el plan: las marcas | `team`, con el límite `brands` |
| [Zernio](https://zernio.com/pricing) | Un perfil para cada marca, con sus cuentas sociales | No le hace falta | **Cada cuenta social** que se conecta | `team`, con el límite `social_accounts` |

> **Ejemplo, como HighLevel (`agency`).** Una agencia de mercadeo maneja las ventas de sus clientes.
>
> - **Quién paga y quién entra:** la agencia paga una suscripción. Su equipo entra a los clientes, y a una persona se le puede dar [solo uno de ellos](https://help.gohighlevel.com/support/solutions/articles/48000982600-user-access).
> - **Dentro de la cuenta:** una subcuenta para cada cliente, con sus contactos y su gente.
> - **Cómo cobra:** por el plan. Después la agencia les cobra a sus clientes [lo que ella decide](https://help.gohighlevel.com/support/solutions/articles/155000002095-rebilling-wallets-faqs), y los planes más grandes les muestran el logo de la agencia.
> - **Por qué le sirve esa forma:** una sola venta trae muchos clientes, y una agencia no se va fácil, porque sus clientes trabajan ahí.
> - **En Tenshi:** la forma `agency` con `TENANCY.SUB_ACCOUNT_BILLING=parent`, el límite `client_workspaces` en cada plan y la función `white_label` en los más grandes ([4.3](#43-una-agencia-que-lleva-clientes)). Lo que el cliente le paga a la agencia va por fuera de Tenshi.

> **Ejemplo, como Zernio (`team` con una tabla).** Una plataforma para publicar en muchas redes sociales.
>
> - **Quién paga y quién entra:** paga un espacio de trabajo, y entra su equipo. A una persona se la puede [limitar a algunos perfiles](https://docs.zernio.com/security), pero sigue siendo alguien de ese equipo, no un cliente con un espacio propio.
> - **Dentro de la cuenta:** un [perfil](https://docs.zernio.com/glossary) para cada marca o cada cliente. El cliente abre un enlace, conecta su cuenta social y no tiene que hacer nada más.
> - **Cómo cobra:** por cada cuenta conectada, y cada una cuesta menos cuando hay más. No hay planes ni un precio por persona.
> - **Por qué le sirve esa forma:** lo que crece son las cuentas, no las personas.
> - **En Tenshi:** la forma `team`, una tabla de marcas y los límites `brands` y `social_accounts`. Tenshi no tiene un precio por cada cuenta ni por cada cliente: vende escalones, por ejemplo de 10, 50 y 200 cuentas.

**¿Cuál elijo?** Si alguien de cada empresa entra a ver solo la suya, `agency`. Si no, la tabla. Y la agencia paga por todos (`parent`), a menos que quien te compra de verdad sea cada cliente (`each`). El día que los clientes de una tabla quieran entrar, puedes prender `agency`.

### 3.5 Una herramienta para tu propia empresa: `personal`, con `basic`

> **Ejemplo, como Basecamp en sus primeros días.** Un estudio de diseño web lo construyó para ordenar sus propios proyectos. Sus clientes lo vieron y también lo querían, así que el estudio lo terminó y lo vendió. Cerca de un año después dejaba más que el diseño ([la historia](https://basecamp.com/about)). Funciona porque lo usas todos los días antes de que alguien pague. En Tenshi: empieza con el atajo `basic`, y [cambia la forma](PRODUCT-SHAPES.md#9-cambiar-la-forma-después) el día que lo vendas.

## 4. Cuatro ejemplos completos

Toma el más parecido y cambia los nombres y los números. Los precios son ejemplos, no un consejo sobre tu mercado. Todos los montos de `plans.json` van en **unidades menores**: `600` son 6.00 USD.

Un proyecto nuevo ya trae planes de ejemplo: `free` (el plan por defecto), `pro` y, con la forma `agency`, `agency`. Los ejemplos reutilizan `free` y archivan los que no venden. Archivar no se puede deshacer: si no estás seguro, usa otros códigos para tus planes.

### 4.1 Una aplicación para una persona, sin IA

*Un registro de hábitos. Cualquiera se registra, lo usa gratis y paga para tener más hábitos.*

| | |
|---|---|
| Forma | `personal`: nadie comparte una cuenta |
| Qué crece | Los hábitos. El plan gratis permite 3 |
| Forma de cobrar | Por mes, cada 6 meses y por año |
| Proveedor | Stripe: renueva solo |
| IA | No tiene |

```bash
npm run tenshi init -- --preset=saas --shape=personal --payments=fake,stripe
npm run tenshi config set -- PLANS.TRIAL_PAYMENT_METHOD=end PAYMENTS.DEFAULT_PROVIDER=stripe --dry-run
```

```json
{
    "plans": [
        {
            "code": "free", "name": "Free", "is_default": true, "is_public": true,
            "limits": { "habits": 3 }, "prices": []
        },
        {
            "code": "pro", "name": "Pro", "is_public": true, "features": [],
            "limits": { "habits": 100 },
            "prices": [
                { "type": "recurring", "amount": 600, "currency": "USD", "interval": "month", "trial_days": 14 },
                { "type": "recurring", "amount": 3300, "currency": "USD", "interval": "month", "interval_count": 6 },
                { "type": "recurring", "amount": 6000, "currency": "USD", "interval": "year" }
            ]
        }
    ]
}
```

| Plan | Por mes | Cada 6 meses | Por año | Hábitos |
|---|---|---|---|---|
| Gratis | 0 | | | 3 |
| Pro | 6.00 | 33.00 (5.50 al mes) | 60.00 (5.00 al mes) | 100 |

**Por qué.** Un cliente gratis te cuesta casi nada y se lo cuenta a otros, así que el plan gratis hace la venta, y los 14 días de prueba dejan sentir Pro. Hay un solo plan de pago: nadie tiene que comparar. El límite es un número que la persona siente en el cuarto hábito. No hay nada «ilimitado»: 100 es más de lo que cualquiera necesita, y te protege del abuso.

> **Ejemplo, como Habitify.** Su plan gratis sigue 3 hábitos, y el de pago no tiene límite ([precios](https://habitify.me/pricing)). Funciona porque la persona encuentra el límite justo cuando quiere más. **En qué se diferencia:** Habitify también vende un pago para siempre. Aquí hay un precio de 6 meses en su lugar, porque un cliente para siempre te cuesta dinero todos los años.

### 4.2 Una herramienta para empresas, con IA

*Una mesa de ayuda donde la IA redacta el borrador de las respuestas. Una empresa se registra, invita a su equipo y paga una sola cuenta.*

| | |
|---|---|
| Forma | `team`: el cliente es la empresa |
| Qué crece | Las personas, los proyectos y la IA que usa |
| Forma de cobrar | Por mes y por año, más paquetes de créditos |
| Proveedor | Stripe |
| IA | Dos niveles: un modelo barato para todo el que paga, y uno más grande en el plan más alto |

```bash
npm run tenshi init -- --preset=saas-ai --shape=team --payments=fake,stripe --ai-provider=anthropic --credits=true
npm run tenshi config set -- AI.MODEL=cheap-model AI.TIERS.advanced=smart,default AI.PLAN_FEATURES=agents CREDITS.TRIAL_AI_BUDGET_USD=1 \
  'AI.PROFILES.smart={"PROVIDER":"anthropic","MODEL":"big-model"}' \
  'AI.PRICES={"cheap-model":{"INPUT_PER_MILLION":1,"OUTPUT_PER_MILLION":5,"SINCE":"2026-12-01"},"big-model":{"INPUT_PER_MILLION":3,"OUTPUT_PER_MILLION":15,"SINCE":"2026-12-01"}}' --dry-run
```

`cheap-model` y `big-model` ocupan el lugar de los nombres exactos de dos modelos de tu proveedor, y los precios (dólares por cada millón de tokens) son los de su página el día que escribes en `SINCE`. El nivel «estándar» ya usa `AI.MODEL` (el perfil `default`).

```json
{
    "plans": [
        {
            "code": "free", "name": "Free", "is_default": true, "is_public": true,
            "limits": { "members": 2, "projects": 2 }, "prices": []
        },
        {
            "code": "team", "name": "Team", "is_public": true, "features": ["branding"],
            "limits": { "members": 10, "projects": 50 }, "credits": { "ai": 2000 },
            "prices": [
                { "type": "recurring", "amount": 2900, "currency": "USD", "interval": "month", "trial_days": 14 },
                { "type": "recurring", "amount": 29000, "currency": "USD", "interval": "year" }
            ]
        },
        {
            "code": "business", "name": "Business", "is_public": true, "features": ["branding", "ai_advanced", "ai_agents"],
            "limits": { "members": 30, "projects": 500 }, "credits": { "ai": 5000 },
            "prices": [
                { "type": "recurring", "amount": 7900, "currency": "USD", "interval": "month" },
                { "type": "recurring", "amount": 79000, "currency": "USD", "interval": "year" }
            ]
        },
        { "code": "pro", "status": "archived" }
    ],
    "credit_packs": [
        { "name": "1,000 credits", "credits": 1000, "price": 1200, "currency": "USD" }
    ]
}
```

| Plan | Por mes | Por año | Personas | Proyectos | Créditos de IA al mes | Nivel de IA |
|---|---|---|---|---|---|---|
| Gratis | 0 | | 2 | 2 | 0, o un paquete | Estándar, solo con un paquete |
| Team | 29.00 | 290.00 | 10 | 50 | 2,000 | Estándar |
| Business | 79.00 | 790.00 | 30 | 500 | 5,000 | Estándar y avanzada, y los agentes |

**Por qué.** Dos personas en Gratis alcanzan para ver que funciona, y la tercera hace pagar a la empresa. Los planes van por tamaño, así el cliente sabe cuánto va a pagar antes de que llegue el cobro. Los créditos cumplen la regla del margen también en el precio anual ([la cuenta](#82-cuántos-créditos-puede-dar-un-plan)). El plan Gratis no da créditos porque los dos modelos te cuestan dinero. Si tienes un modelo local, agrega `"credits": { "ai": 100 }` a Gratis y ese modelo a `AI.TIERS.standard`.

> **Ejemplo, como Freshdesk.** Una mesa de ayuda con 14 días de prueba que cobra por cada persona que contesta. Su IA se paga aparte: el asistente tiene un precio por persona, y las respuestas automáticas se venden en paquetes ([precios](https://www.freshworks.com/freshdesk/pricing/)). **En qué se diferencia:** aquí los planes van por tamaño, como en Basecamp, y los créditos vienen dentro. Una empresa pequeña ve un solo número. Para cobrar como Freshdesk, usa `"per_seat": true`.

**Un paso más para el modelo grande.** Cuesta el triple, así que necesita su propia tarifa: 750 créditos por cada millón de tokens de entrada y 3,750 por cada millón de salida, en la pantalla `/platform/credit-rates` (o con `POST /ai_credit_rate/add`). Mientras no la escribas, Tenshi tiene ese modelo **bloqueado**, porque con la tarifa por defecto no dejaría margen.

### 4.3 Una agencia que lleva clientes

*Una plataforma para agencias de mercadeo. La agencia paga una sola cuenta, y cada cliente suyo entra a aprobar las publicaciones, con la marca de la agencia.*

| | |
|---|---|
| Forma | `agency`, y la agencia paga por todos sus clientes |
| Qué crece | Los espacios de cliente |
| Forma de cobrar | Por mes y por año |
| Proveedor | Stripe, o PayPal donde Stripe no funciona |
| IA | Para el equipo de la agencia |

```bash
npm run tenshi init -- --preset=saas-ai --shape=agency --payments=fake,stripe --ai-provider=anthropic --credits=true
npm run tenshi config set -- TENANCY.SUB_ACCOUNT_BILLING=parent TENANCY.ORG_BRANDING=white_label --dry-run
```

```json
{
    "plans": [
        {
            "code": "free", "name": "No plan", "is_default": true, "is_public": false,
            "limits": { "members": 1, "client_workspaces": 0 }, "prices": []
        },
        {
            "code": "starter", "name": "Starter", "is_public": true, "features": ["branding"],
            "limits": { "members": 3, "client_workspaces": 3 }, "credits": { "ai": 1500 },
            "prices": [
                { "type": "recurring", "amount": 2900, "currency": "USD", "interval": "month", "trial_days": 14 },
                { "type": "recurring", "amount": 29000, "currency": "USD", "interval": "year" }
            ]
        },
        {
            "code": "studio", "name": "Studio", "is_public": true, "features": ["branding", "white_label"],
            "limits": { "members": 10, "client_workspaces": 10 }, "credits": { "ai": 4000 },
            "prices": [
                { "type": "recurring", "amount": 7900, "currency": "USD", "interval": "month" },
                { "type": "recurring", "amount": 79000, "currency": "USD", "interval": "year" }
            ]
        },
        {
            "code": "scale", "name": "Scale", "is_public": true, "features": ["branding", "white_label", "ai_advanced"],
            "limits": { "members": 25, "client_workspaces": 30 }, "credits": { "ai": 10000 },
            "prices": [
                { "type": "recurring", "amount": 19900, "currency": "USD", "interval": "month" },
                { "type": "recurring", "amount": 199000, "currency": "USD", "interval": "year" }
            ]
        },
        { "code": "pro", "status": "archived" },
        { "code": "agency", "status": "archived" }
    ],
    "credit_packs": [
        { "name": "1,000 credits", "credits": 1000, "price": 1200, "currency": "USD" }
    ]
}
```

| Plan | Por mes | Por año | Clientes | Personas de la agencia | Créditos de IA al mes | Marca |
|---|---|---|---|---|---|---|
| Starter | 29.00 | 290.00 | 3 | 3 | 1,500 | Su logo y su color |
| Studio | 79.00 | 790.00 | 10 | 10 | 4,000 | Marca blanca: la tuya desaparece |
| Scale | 199.00 | 1,990.00 | 30 | 25 | 10,000 | Marca blanca |

Los modelos, sus precios y los niveles de la IA se configuran como en [4.2](#42-una-herramienta-para-empresas-con-ia).

**Por qué.** Una agencia cuenta sus clientes, así que sabe cuál es su plan de un vistazo, y cada cliente le cuesta menos cuando crece (9.67, 7.90, 6.63). No hay plan gratis: cada agencia trae a mucha gente, así que das una prueba. Un producto sin plan gratis igual necesita un **plan por defecto**, porque quien no tiene suscripción está en él: aquí está oculto y no da nada.

> **Ejemplo, como HighLevel.** Tres clientes en el primer plan, 14 días de prueba, sin plan gratis, y el primer plan por año cuesta diez meses ([precios](https://www.gohighlevel.com/pricing)). **En qué se diferencia:** desde su segundo plan, HighLevel no limita los clientes. Aquí todos los planes tienen un número, porque cada cliente usa archivos e IA que pagas tú.

**Tres cosas que conviene saber.**

- Sin el límite `client_workspaces`, un plan **no permite** ningún cliente.
- Los límites son por espacio: en Studio, cada cliente puede tener hasta 10 personas suyas, aparte de las 10 de la agencia.
- Los créditos del plan van al espacio de la **agencia**. Un espacio de cliente tiene su propia billetera, que empieza vacía. Si la IA se usa ahí dentro, compra un paquete ahí quien puede pagar en ese espacio.

### 4.4 Un producto para tiendas de un país, pagado por transferencia

*Una herramienta de facturas para tiendas de un solo país, donde poca gente paga con tarjeta por internet.*

| | |
|---|---|
| Forma | `team-solo`: una tienda con sus empleados, o una persona |
| Qué crece | Las facturas de cada mes |
| Forma de cobrar | **Prepago**: 6 o 12 meses en un solo pago |
| Proveedor | Manual: el cliente sube el comprobante y tú lo apruebas |
| IA | No tiene |

```bash
npm run tenshi init -- --preset=saas --shape=team-solo --payments=manual
npm run tenshi config set -- PAYMENTS.PROVIDERS.MANUAL.METHODS.SINPE_MOVIL.ENABLED=false \
  PAYMENTS.PROVIDERS.MANUAL.METHODS.BANK_TRANSFER.BANK_NAME="Your bank" \
  PAYMENTS.PROVIDERS.MANUAL.METHODS.BANK_TRANSFER.ACCOUNT_NAME="Your company" \
  PAYMENTS.PROVIDERS.MANUAL.METHODS.BANK_TRANSFER.IBAN="your account" --dry-run
```

```json
{
    "plans": [
        {
            "code": "free", "name": "Free", "is_default": true, "is_public": true,
            "limits": { "members": 1, "invoices_per_month": 10 }, "prices": []
        },
        {
            "code": "shop", "name": "Shop", "is_public": true,
            "limits": { "members": 5, "invoices_per_month": 500 },
            "prices": [
                { "type": "prepaid", "amount": 9000, "currency": "USD", "interval": "month", "period_count": 6 },
                { "type": "prepaid", "amount": 15000, "currency": "USD", "interval": "month", "period_count": 12 }
            ]
        },
        { "code": "pro", "status": "archived" }
    ]
}
```

| Plan | 6 meses | 12 meses | Personas | Facturas al mes |
|---|---|---|---|---|
| Gratis | 0 | | 1 | 10 |
| Shop | 90.00 (15.00 al mes) | 150.00 (12.50 al mes) | 5 | 500 |

**Por qué.** Aprobar una transferencia le toma unos minutos a una persona. Con precios prepagados lo haces una o dos veces al año por cliente, no doce. Nada se renueva solo: `PLANS.EXPIRY_NOTICE_DAYS` (7) días antes del final, el cliente recibe el aviso de volver a pagar. Pagar antes no le quita nada: los meses nuevos empiezan cuando terminan los anteriores. No hay prueba con tarjeta, porque una transferencia no guarda ninguna.

> **Ejemplo, como Alegra.** Facturas para empresas pequeñas de Latinoamérica. Sus planes van por facturas al mes y por personas: en Costa Rica, 10 facturas y 1 persona en el primero, 50 y 3 en el segundo ([planes](https://www.alegra.com/costarica/precios/)). **En qué se diferencia:** Alegra [cobra sola una tarjeta guardada](https://ayuda.alegra.com/col/como-pagar-tu-plan). Aquí el cliente paga meses por adelantado con una transferencia, como en Mullvad ([6.2](#62-las-formas-de-pagar)).

Cuando tengas más clientes, enciende un proveedor de tarjetas **junto al** manual. Cada cliente elige, y nadie tiene que cambiar.

## 5. El super admin

El super admin eres **tú**: la cuenta que maneja la plataforma. No es un cliente: no compra ningún plan, y con empresas no necesita una propia.

### Cómo se crea

1. El instalador pide el correo y una contraseña oculta. Si dejas la contraseña vacía, la escribes tú en `.env`, como `TENSHI_SUPER_ADMIN_PASSWORD`.
2. `npm run setup` (`npm run setup:prod` en el servidor, después del build) crea la cuenta cuando **no existe**. Nunca cambia una que ya existe, así que editar `.env` después no cambia la contraseña.
3. Nadie llega a super admin registrándose. Solo un super admin le da ese rol a otra cuenta.

Usa un correo que controle tu negocio, no uno con el que también quieras probar el producto. Para ver lo que ve un cliente, registra otra cuenta.

### Qué ve y qué hace

| Pantalla de Tenshi Frontend | Para qué sirve |
|---|---|
| `/platform/metrics` | Los ingresos, los clientes nuevos y los que se fueron |
| `/platform/organizations` | Las empresas: suspender, reactivar, entrar como soporte |
| `/platform/users`, `/platform/roles` | Las cuentas, y qué puede hacer cada rol |
| `/platform/plans`, `/platform/coupons` | Lo que vendes y los descuentos |
| `/platform/subscriptions` | Quién tiene cuál plan. Aquí le regalas un plan a un socio |
| `/platform/payments` | Todos los pagos. Aprobar o rechazar una transferencia, reembolsar |
| `/platform/credit-packs`, `/platform/credit-rates`, `/platform/credit-prices` | Cuánto cuesta un paquete, y cuántos créditos gasta cada modelo y cada acción |
| `/platform/ai` | La IA: sus piezas, y lo que te deja cada modelo |
| `/platform/notification`, `/platform/audit` | Escribirles a tus clientes, y ver quién hizo qué |

**Lo que no hace.** No lee los datos de una empresa sin dejar rastro: entra como soporte, con un motivo, solo para leer (`TENANCY.SUPPORT_ACCESS` es `"read"`), y la empresa ve quién entró. Y ninguna pantalla muestra ni cambia una clave o un secreto: solo están en el `.env` del servidor.

> **Ejemplo, como Zendesk.** Su equipo de soporte entra a la cuenta de un cliente solo si el cliente lo permite. Viene apagado, y el cliente elige por cuánto tiempo: un día, una semana, un mes o más ([cómo](https://support.zendesk.com/hc/en-us/articles/4408824477082-Granting-Zendesk-temporary-access-to-assume-your-account)). Funciona porque la gente confía en quien pide permiso. En Tenshi: `TENANCY.SUPPORT_ACCESS` en `"read"`, o en `"off"` si prometes que nadie entra.

### El primer día

- [ ] Inicia sesión y **cambia la contraseña** que escribiste en el instalador.
- [ ] Activa la verificación en dos pasos y guarda sus códigos de recuperación en un lugar seguro. Para que sea obligatoria en este rol: `npm run tenshi config set -- TWO_FACTOR.REQUIRED_ROLES=super_admin` (el instalador ya escribió `TENSHI_TWO_FACTOR_ENCRYPTION_KEY` en `.env`).
- [ ] Dale el rol a una **segunda cuenta**, de alguien de confianza (`/platform/users`, o `PUT /users/:id/role`). Si pierdes el acceso a la tuya, la plataforma sigue teniendo dueño. Tenshi nunca permite quedar sin ningún super admin.
- [ ] Para quien solo te ayuda, crea un rol más pequeño (`/platform/roles/new`). Para aprobar transferencias necesita `payment.get_all` y `payment.update`, y nada más.
- [ ] Escribe quién vende, para los recibos: `PAYMENTS.RECEIPTS.SELLER.LEGAL_NAME`, `.TAX_ID`, `.ADDRESS` y `.EMAIL`.
- [ ] Aplica tu `plans.json` y mira la página de precios sin iniciar sesión.
- [ ] **Compra como un cliente**: otra cuenta, el proveedor de prueba, el plan más barato. Busca ese pago en `/platform/payments` y reembólsalo.

> **Ejemplo, como Google Workspace.** Su consejo para toda empresa: más de un super admin, cada uno una persona distinta, con verificación en dos pasos, y otra cuenta para el trabajo diario ([la página](https://knowledge.workspace.google.com/admin/users/security-best-practices-for-administrator-accounts?hl=en)). Funciona porque un teléfono perdido no cierra la empresa. En Tenshi: la segunda cuenta y `TWO_FACTOR.REQUIRED_ROLES`, en la lista de arriba.

> **Ejemplo, como Stripe.** Tiene un rol solo para reembolsar: esa persona ve los pagos y devuelve el dinero, pero no ve el saldo, las claves ni los ajustes ([roles](https://docs.stripe.com/get-started/account/teams/roles)). Funciona porque un error, o una contraseña robada, hace poco daño. En Tenshi: el rol pequeño de la lista de arriba.

Más: [roles y permisos](modules/roles-and-permissions.md), [visitas de soporte](modules/multi-tenant.md), [la configuración de la cuenta](CONFIGURATION.md#super_admin).

## 6. Planes y precios

### 6.1 Cuántos planes

Dos o tres en la página. Uno gratis (o una prueba), el que quieres que compre la mayoría, y uno más grande que lo haga ver razonable. Con más de tres, la gente compara en vez de comprar.

Cambia **un límite** que el cliente entienda, no diez. Para lo demás usa `features`, que son sí o no. Un límite que no escribes **no tiene límite**: escribe en todos los planes cada uno que te cueste dinero.

| ¿Plan gratis o prueba? | Elige |
|---|---|
| Un cliente gratis te cuesta casi nada y trae a otros | Un plan gratis |
| Cada cliente te cuesta dinero desde el primer día, o trae a todo un equipo | Una prueba de 14 días |
| Las dos cosas son ciertas | Las dos: termina la prueba y el cliente se queda en Gratis |

> **Ejemplo, como Todoist.** Tres planes. El gratis tiene 5 proyectos personales, Pro tiene 300, y Business es para equipos y cobra por persona ([precios](https://www.todoist.com/pricing)). Funciona porque un solo número explica la diferencia. En Tenshi: el mismo límite, `projects`, con otro número en cada plan.

> **Ejemplo, como Slack y como Shopify.** Slack tiene las dos cosas: una prueba del plan de pago sin tarjeta, y al final la empresa vuelve al gratis ([cómo](https://slack.com/help/articles/202878523-Try-a-paid-Slack-plan-for-free)). Shopify no tiene plan gratis: unos días de prueba, también sin tarjeta, y después pagas ([precios](https://www.shopify.com/pricing)). Slack pasa de persona a persona, así que un cliente gratis trae a otros. Una tienda que vende ya puede pagar. En Tenshi: `trial_days` en el precio, y un plan por defecto que sea el gratis o uno oculto.

### 6.2 Las formas de pagar

Un plan puede tener varios precios. La página de precios los agrupa, y el cliente elige cada cuánto paga.

| El cliente paga | En `plans.json` | Úsalo cuando | Como |
|---|---|---|---|
| Cada mes | `"type": "recurring", "interval": "month"` | Siempre: es el sí más fácil | [Todoist](https://www.todoist.com/pricing) |
| Cada 3 o 6 meses | `"type": "recurring", "interval": "month", "interval_count": 6` | Tus clientes piensan en trimestres o en temporadas | [Babbel](https://support.babbel.com/hc/en-us/articles/205600328-Timing-of-subscription-payments) |
| Cada año | `"type": "recurring", "interval": "year"` | Siempre, junto al mensual, con un descuento | Todoist |
| Varios meses en un solo pago, sin renovar | `"type": "prepaid", "interval": "month", "period_count": 6` | Transferencia, o clientes que no quieren cobros automáticos | [Mullvad](https://mullvad.net/en/pricing) |
| Una vez, para siempre | `"type": "lifetime"` | Una oferta de lanzamiento con pocos cupos. Ese cliente te cuesta dinero todos los años. No puede dar créditos de un modelo de IA de pago | [Plex](https://www.plex.tv/blog/new-lifetime-plex-pass-pricing/) |
| Por cada persona | `"per_seat": true` en un precio recurrente o prepagado | Cada persona nueva le saca provecho. Necesita empresas y `TENANCY.SEATS` | [Slack](https://slack.com/help/articles/218915077-Slacks-Fair-Billing-Policy) |

**¿Cuál elijo?** Por mes y por año. Dos precios alcanzan para casi todos, y es el estándar de la industria. Agrega 6 meses solo si tus clientes lo piden.

> **Ejemplo, como Babbel.** Enseña idiomas y vende períodos de varios meses. Seis meses se cobran completos al principio, y se renuevan solos ([cómo cobra](https://support.babbel.com/hc/en-us/articles/205600328-Timing-of-subscription-payments)). Funciona porque aprender toma meses, no días. En Tenshi: `"interval_count": 6`.

> **Ejemplo, como Mullvad.** Vende tiempo: pagas, y los meses se suman a tu cuenta. Los clientes nuevos no tienen renovación automática, y la razón es [guardar menos datos](https://mullvad.net/en/blog/were-removing-the-option-to-create-new-subscriptions). No hay que volver a cobrar nada, así que una transferencia sirve igual que una tarjeta. En Tenshi: un precio `prepaid`.

> **Ejemplo, como Plex.** Vende por mes, por año y para siempre. En julio de 2026 el pago para siempre subió de [249.99 USD](https://www.plex.tv/blog/important-2025-plex-updates/) a [749.99](https://www.plex.tv/blog/new-lifetime-plex-pass-pricing/). La lección: quien pagó una vez no vuelve a pagar, y el producto sigue costando dinero. En Tenshi: `lifetime` solo para un lanzamiento, con pocos cupos.

Quien ya paga conserva el precio que tiene. Cuando lo cambias, el precio viejo se archiva y solo los clientes nuevos ven el nuevo. El detalle está en [Facturación 3.14](modules/billing.md#314-los-planes-en-un-archivo-plans-apply-y-plans-export) y [por persona en la 3.12](modules/billing.md#312-cobro-por-asiento).

### 6.3 Un descuento por pagar 6 o 12 meses, o un cupón

Se parecen y no son lo mismo.

| | Un precio más bajo por 6 o 12 meses | Un cupón |
|---|---|---|
| Qué es | Otro precio del mismo plan, siempre en la página | Un código que el cliente escribe |
| Quién lo recibe | Todo el que paga por adelantado | Quien tiene el código |
| Qué ganas | El dinero de 6 o 12 meses hoy, y menos gente que se va | Una razón para comprar ahora |
| Las renovaciones automáticas | Funcionan como siempre | Con Stripe, o PayPal en automático, el proveedor no conoce el cupón. Tenshi renueva en su lugar, y el cliente paga cada período a mano |
| Úsalo para | Tu oferta normal | Una campaña, un primer mes a mitad de precio, un cliente especial |

Cuánto rebajar, con un plan de 10.00 al mes:

| | Precio | Al mes | Descuento |
|---|---|---|---|
| Por mes | 10.00 | 10.00 | |
| Cada 6 meses | 54.00 | 9.00 | 10 % |
| Por año | 100.00 | 8.33 | 2 meses gratis (16.7 %) |

**¿Cuál elijo?** Para «paga por adelantado y te sale más barato», siempre un **precio**, nunca un cupón para siempre. Para una campaña, un cupón con `"duration": "once"`, una fecha de fin (`expires_at`) y un uso por cliente (`"max_per_owner": 1`). Para regalarle un plan completo a un socio, ninguno de los dos: lo da la plataforma en `/platform/subscriptions`.

> **Ejemplo, como DuckDuckGo: un precio.** Su suscripción cuesta 9.99 USD al mes o 99.99 al año en Estados Unidos, en diciembre de 2026: doce meses por el precio de diez ([precios](https://duckduckgo.com/duckduckgo-help-pages/get-duckduckgo/how-much-does-duckduckgo-cost)). Todos lo ven, y no hay ningún código que buscar. En Tenshi: un precio más del mismo plan, con `"interval": "year"`.

> **Ejemplo, como Squarespace: un cupón.** Sus códigos rebajan solo el primer pago. Las renovaciones van al precio normal ([la regla](https://support.squarespace.com/hc/en-us/articles/206566697-Redeem-an-offer-code-for-Squarespace)). Funciona porque el código ayuda a decidirse hoy y no te cuesta todos los años. En Tenshi: un cupón con `"duration": "once"`.

> **Ejemplo, como Canva: un plan regalado.** Les da sus herramientas de pago a organizaciones sin fines de lucro, para un equipo de hasta 50 personas ([el programa](https://www.canva.com/help/canva-for-nonprofits/)). No es un código que cualquiera pueda copiar: se revisa cada solicitud. En Tenshi: un plan de cortesía, en `/platform/subscriptions`.

Con un precio de 6 o 12 meses, los créditos de la IA igual llegan **cada mes**.

### 6.4 Escríbelo y míralo

```bash
npm run tenshi plans -- apply --file=plans.json --dry-run
npm run tenshi plans -- apply --file=plans.json
```

Es todo o nada, y la segunda vez dice «Nothing to change». Un plan que perdería dinero con la IA también se rechaza aquí.

## 7. Cobrar

| Proveedor | Sirve para | Qué debes saber |
|---|---|---|
| **Stripe** | La elección normal, si tu país está en su lista | Tarjetas, Apple Pay y Google Pay. Renueva solo, guarda la tarjeta de una prueba y cobra por persona |
| **PayPal** | Stripe no está en tu país, o tus clientes confían más en PayPal | `PAYMENTS.PROVIDERS.PAYPAL.RENEWAL`: `manual` (el cliente paga cada período y recibe un recordatorio) o `automatic` (necesita un plan creado en PayPal por cada precio) |
| **Tilopay** | Tarjetas en Centroamérica | Tenshi renueva con la tarjeta guardada |
| **Manual** | Transferencia o SINPE Móvil, pocos clientes, montos grandes | No tiene comisión. Una persona aprueba cada pago, y nada se renueva solo |
| **Fake** | Tu computadora | No cobra nada. El servidor no arranca en producción con él |

**¿Cuál elijo?** Uno que cobre tarjetas y renueve solo, y el manual al lado si tus clientes lo piden. Cada proveedor cobra una comisión: mírala antes de poner un precio menor que 5.00.

> **Ejemplo, como Freshdesk.** Solo tarjetas, ni siquiera PayPal ([qué acepta](https://www.freshworks.com/freshdesk/pricing/)). Funciona porque un único método, que renueva por su cuenta, da menos trabajo. En Tenshi: un proveedor encendido, y nada más hasta que alguien lo pida.

> **Ejemplo, como Slack.** Tarjeta para todos. Una factura, pagada con cheque o depósito, solo para quien paga el año completo y tiene mucha gente ([las reglas](https://slack.com/help/articles/360002038947-Supported-payment-methods)). Funciona porque cada pago a mano le quita tiempo a una persona, así que tiene que ser grande. En Tenshi: Stripe, y el proveedor manual al lado con un precio `prepaid` de 12 meses.

**El detalle que se olvida con Stripe.** Solo renueva por su cuenta cuando el precio de Tenshi conoce a su gemelo en Stripe. Crea allá un precio por cada precio tuyo, con el mismo monto y el mismo período, y escribe su id en `plans.json`:

```json
{ "type": "recurring", "amount": 2900, "currency": "USD", "interval": "month", "provider_price_ids": { "STRIPE": "price_..." } }
```

Sin él la compra funciona, pero el cliente tiene que pagar cada período a mano.

**Una transferencia aprobada a mano**, paso a paso:

1. El cliente elige el plan y ve tu cuenta y una referencia.
2. Paga en su banco y sube el comprobante.
3. Abres `/platform/payments`, miras el comprobante **y tu banco**, y presionas Aprobar. El plan empieza, y el cliente recibe un recibo.
4. Si algo está mal, presionas Rechazar con un motivo que el cliente lee.

**Primero el modo de prueba.** Con las claves de prueba del proveedor no se cobra nada. `npm run test:sandbox -- --provider=stripe` paga, recibe el webhook, reembolsa y cambia de plan. Dónde está cada clave lo dice [el sandbox de pagos](PAYMENTS-SANDBOX.md), y todo lo demás está en [Pagos](modules/payments.md).

**Lo que Tenshi no hace:** no calcula impuestos ni emite la factura electrónica oficial de un país. Da un recibo numerado en PDF. Pregúntale a tu contador qué más necesitas.

## 8. La IA, sin perder dinero

La IA es lo único que te cuesta dinero **cada vez** que alguien la usa. Tenshi la cuenta en créditos, y revisa que nunca la vendas por debajo de lo que cuesta.

### 8.1 Un modelo local o un proveedor de pago

| | Local (Ollama) | De pago (OpenAI, Anthropic, Gemini) |
|---|---|---|
| Costo | Nada por cada uso. Pagas un servidor con memoria suficiente | Por cada uso, por tokens |
| Calidad | Alcanza para clasificar, resumir y preguntas sencillas | Mejor para escribir, razonar y usar tu aplicación |
| Privacidad | Nada sale de tu servidor | El texto va al proveedor: dilo en tus términos |
| Plan gratis | Puede dar créditos | No da: quien está en Gratis compra un paquete |

**¿Cuál elijo?** Los dos. El modelo local en `AI.TIERS.standard` para el plan gratis, y uno de pago para quien paga. Si no tienes un servidor para un modelo local, solo el de pago, y un plan Gratis sin créditos. Antes de dejar que un modelo trabaje dentro de tu aplicación, mídelo: `npm run ai:exam -- --profile=<name>`.

> **Ejemplo, como JetBrains.** En su plan gratis de IA, los modelos de la nube tienen una cantidad pequeña al mes, y los que corren en tu propia computadora (con Ollama, por ejemplo) no se cuentan ([cómo](https://youtrack.jetbrains.com/articles/SUPPORT-A-1903/How-to-use-JetBrains-AI-Assistant-with-local-models-for-free)). Funciona porque el cliente gratis no cuesta casi nada. En Tenshi: el modelo local en el nivel estándar.

> **Ejemplo, como DuckDuckGo.** Su chat tiene modelos pequeños gratis, más grandes para quien se suscribe, y los mayores en el plan más alto ([los modelos](https://duckduckgo.com/duckduckgo-help-pages/duckai)). El cliente compra un nivel, así que los modelos pueden cambiar sin tocar el precio. En Tenshi: `AI.TIERS` y la función `ai_advanced` en el plan de pago.

### 8.2 Cuántos créditos puede dar un plan

Son dos reglas, y el servidor revisa las dos, también en `plans -- apply`:

- **El plan.** Todos sus créditos, gastados en el modelo más caro que puede usar, cuestan como mucho el **35 %** de su precio (`AI.MARGIN.PLAN_MAX_PERCENT`).
- **El modelo.** Lo que trae un crédito deja al menos el **30 %** de margen (`AI.MARGIN.MIN_PERCENT`).

La cuenta, con el modelo de ejemplo de la sección 4: 1.00 USD por cada millón de tokens de entrada y 5.00 por cada millón de salida. La tarifa por defecto es de 250 créditos por cada millón de tokens de entrada y 1,250 por cada millón de salida.

```text
un crédito te cuesta = el mayor entre 1.00 / 250 y 5.00 / 1250   = 0.004 USD
el mes que cobras    = el más barato: 290.00 al año / 12          = 24.16 USD   (no 29.00)
lo más que puede dar = 35 % de 24.16 / 0.004                      = 2,114       -> da 2,000
```

El precio anual es el que decide, porque tiene el mes más barato. Todos los planes de la sección 4:

| Plan | El mes más barato | Lo más que puede dar | Da | Si el cliente los gasta todos | Del mes más barato |
|---|---|---|---|---|---|
| Team | 24.16 | 2,114 | 2,000 | 8.00 USD | 33.1 % |
| Business | 65.83 | 5,760 | 5,000 | 20.00 USD | 30.4 % |
| Starter | 24.16 | 2,114 | 1,500 | 6.00 USD | 24.8 % |
| Studio | 65.83 | 5,760 | 4,000 | 16.00 USD | 24.3 % |
| Scale | 165.83 | 14,510 | 10,000 | 40.00 USD | 24.1 % |

El paquete de 1,000 créditos por 12.00 vende cada crédito a 0.012. Cuesta 0.004, así que deja el 66.7 %, muy por encima del 30 %.

Como guía para tus clientes: con un modelo barato, una pregunta gasta cerca de 1 crédito, y una que busca datos en tu aplicación, cerca de 2.

**Lo que la regla no ve.** Los **cupones**: con un 30 % de descuento, un plan que estaba en el 35 % queda en el 50 %, y cerca del 65 % de descuento la IA sola se come todo el precio. Tampoco están la comisión del proveedor de pagos ni tu servidor. Deja espacio.

> **Ejemplo, como GitHub Copilot.** Una pregunta corta y un trabajo de horas le podían costar lo mismo al cliente. En junio de 2026 cambió a créditos que cuentan los tokens y el precio de cada modelo, para cobrar lo que se usa de verdad ([por qué](https://blog.github.com/news-insights/company-news/github-copilot-is-moving-to-usage-based-billing/)). Cada plan trae sus créditos al mes, y un modelo grande gasta más. En Tenshi: la tarifa de cada modelo y las dos reglas de arriba hacen esto desde el primer día.

### 8.3 Quién paga, y qué pasa al final

| Decisión | Recomendado | Clave | Como |
|---|---|---|---|
| Créditos en el plan, paquetes, o los dos | Los dos: el plan para el uso normal, los paquetes para el resto | `credits` en el plan y `credit_packs` | [Midjourney](https://docs.midjourney.com/hc/en-us/articles/33570952624141-Purchasing-Extra-Fast-Time): tiempo en el plan, y más horas aparte |
| Se acaban los créditos | Un paquete, o un paquete que se compra solo | `CREDITS.AUTO_TOP_UP.ENABLED=true` (por defecto) | [La API de OpenAI](https://help.openai.com/en/articles/8264644-setting-up-and-managing-prepaid-api-billing): compra más cuando el saldo baja de lo que elijas, con un tope al mes |
| Usar ahora y pagar al final del mes | No, hasta que tus clientes sean empresas con una tarjeta guardada | `CREDITS.OVERAGE.ENABLED=false` (por defecto) | [GitHub Copilot](https://docs.github.com/en/copilot/concepts/billing-and-usage/individuals/billing): solo hasta el presupuesto que escribe el cliente |
| Lo que sobra al final del mes | Se pierde. Los créditos de un paquete duran 12 meses | `CREDITS.ROLLOVER=false`, `CREDITS.PACK_EXPIRY_MONTHS=12` | En GitHub Copilot se pierde lo que sobra. [JetBrains](https://www.jetbrains.com/help/ai-assistant/licensing-and-subscriptions.html) guarda 12 meses lo que compras |
| IA en la prueba | Un presupuesto pequeño en dólares: con 1.00, una prueba da 250 créditos del modelo de ejemplo | `CREDITS.TRIAL_AI_BUDGET_USD=1` (con 0, el valor por defecto, no da IA de pago) | [Freshdesk](https://www.freshworks.com/freshdesk/pricing/): 500 sesiones gratis de su IA, una sola vez por cuenta |
| Un cliente gratis que compra un paquete | Puede usar los modelos de pago con esos créditos | `AI.FREE_PLAN_PAID_MODELS=packs` (por defecto) | JetBrains hace lo contrario: en su plan gratis nadie compra créditos. En Tenshi se parece a `never` |

### 8.4 La búsqueda en la web

Por defecto la IA no busca en la web (`AI.WEB.PROVIDER=none`). `wikipedia` es gratis y no necesita clave, solo un contacto en `AI.WEB.CONTACT`; no tiene noticias ni precios. Una búsqueda de pago encuentra respuestas de hoy, y cada una te cuesta dinero. Su precio en créditos es la acción `ai.web_search`, y mientras ese precio no cubra el costo, la búsqueda queda apagada.

**¿Cuál elijo?** `wikipedia` o nada para empezar. Una de pago cuando tus clientes preguntan por cosas de hoy. La tabla con todas las búsquedas está en [IA y agentes](modules/ai-and-agents.md).

> **Ejemplo, como la API de Claude.** Cada búsqueda se cobra aparte de los tokens: 10 USD por cada 1,000 búsquedas en diciembre de 2026 ([precios](https://platform.claude.com/docs/en/about-claude/pricing#web-search-tool)). Y lo que encuentra también lo lee el modelo, que son más tokens. Por eso necesita un precio propio. En Tenshi: ponle a `ai.web_search` al menos lo que dice `GET /ai/margins`.

Mira `GET /ai/margins` (o `/platform/ai`) después de cada cambio. El detalle está en [Créditos de IA](modules/credits.md).

## 9. Los idiomas

Tenshi trae cinco: inglés, español, portugués de Brasil, chino simplificado y japonés. **¿Cuáles elijo?** Solo aquellos en los que puedes contestarle a un cliente: cada uno es un texto más que hay que mantener bien.

```bash
npm run tenshi config set -- PREFERENCES.LANGUAGES=en,es SERVER.DEFAULT_LANGUAGE=es --dry-run
npm run tenshi email preview
```

Los nombres de tus planes, paquetes y acciones van en cada idioma con `translations` en `plans.json`. El segundo comando escribe todos los correos en una carpeta para que los leas. Mira [Idiomas](modules/i18n.md).

> **Ejemplo, como Basecamp.** Sus pantallas están solo en inglés, y la gente escribe en ellas en cualquier idioma ([su ayuda](https://5.basecamp-help.com/article/1166-using-basecamp-in-other-languages)). Funciona porque un idioma bien hecho vale más que cinco a medias. En Tenshi: `PREFERENCES.LANGUAGES=en`, y los demás el día que puedas contestar en ellos.

> **Ejemplo, como Alegra.** Habla español, y cada país tiene su propia página, con sus planes y sus precios: [Costa Rica](https://www.alegra.com/costarica/precios/), [México](https://www.alegra.com/mexico/precios/) y más. Funciona porque las reglas de las facturas y la moneda cambian de un país a otro, aunque el idioma sea el mismo. En Tenshi: `PREFERENCES.LANGUAGES=es`, y un precio por cada moneda.

## 10. Salir a producción: la lista

Hazla en este orden. El detalle técnico de cada línea está en [Despliegue](DEPLOYMENT.md#lista-de-revisión-para-producción).

**El servidor**

- [ ] Un servidor y un dominio para el backend y otro para la web, los dos con HTTPS.
- [ ] `tenshi-config.prod.json` no tiene secretos. Están en el `.env` del servidor, y son distintos de los de tu computadora.
- [ ] `COMPANY.BACKEND_HOST`, `COMPANY.FRONT_END_HOST` y `SERVER.CORS.ALLOWED_ORIGINS` dicen las direcciones de verdad.
- [ ] Copias de la base de datos todos los días, y **restauraste una** para ver que sirve. Guarda una copia de las claves de cifrado en otro lugar.
- [ ] `npm run tenshi config check -- --env=prod` no tiene problemas. El servidor se niega a arrancar con claves de prueba, con el proveedor `fake` o con direcciones sin `https`.

**Los correos**

- [ ] `EMAIL.PROVIDER` es `resend`, `brevo` o `smtp` (no `log`), y tu dominio está verificado ahí: sin eso, los correos terminan en spam.
- [ ] Recibiste el correo del registro, el de la contraseña y un recibo en un buzón de verdad.
- [ ] ¿Les vas a escribir novedades u ofertas a tus clientes? Enciende [el boletín](modules/notifications-and-email.md#33-el-boletín-novedades-solo-para-quien-dice-que-sí) **antes del primer registro**: `npm run tenshi config set -- EMAIL.NEWSLETTER.ENABLED=true`. Desde ese momento se le pregunta a cada persona, y guardas la prueba de su sí. Más tarde, empiezas de cero.

> **Ejemplo, como GitLab en 2017.** Alguien borró por error la base de datos principal. Las copias diarias estaban fallando, y los correos que lo avisaban eran rechazados, así que nadie lo sabía. Volvió gracias a una copia hecha seis horas antes, y lo que se escribió en medio se perdió ([su propio informe](https://about.gitlab.com/blog/postmortem-of-database-outage-of-january-31/)). Por eso esta lista te pide **restaurar** una copia y **recibir** un correo, no solo configurarlos.

**El dinero**

- [ ] Las claves reales del proveedor en `.env`, su webhook en `https://<tu servidor>/payments/webhooks/<stripe|paypal|tilopay>`, y el proveedor de prueba apagado:

```bash
npm run tenshi config set -- --env=prod PAYMENTS.PROVIDERS.FAKE.ENABLED=false PAYMENTS.DEFAULT_PROVIDER=stripe \
  PAYMENTS.RETURN_URL=https://app.example.com/billing/return PAYMENTS.CANCEL_URL=https://app.example.com/billing/plans?canceled=1 --dry-run
```

- [ ] Los planes están en la base de datos de producción: `npm run plans:apply:prod -- --file=plans.json`.
- [ ] Los recibos dicen quién vende ([el primer día](#el-primer-día)).
- [ ] Compraste el plan más barato con **tu propia tarjeta**, llegó el recibo y lo reembolsaste.

**Los textos legales**

- [ ] Las páginas `/terms` y `/privacy` de la web tienen tus textos, revisados por alguien que conoce la ley de tu país. Si usas IA, dicen qué proveedores reciben los datos.
- [ ] La gente los acepta al registrarse, con su versión: `PRIVACY.REQUIRED_CONSENTS`.
- [ ] **Los reembolsos están escritos** antes de que el primer cliente pregunte: cuántos días, todo o una parte, y qué pasa con un precio anual. Los das en `/platform/payments`. El reembolso de una transferencia solo queda anotado: el dinero lo devuelves tú.
- [ ] Un correo donde la gente pide ayuda, y alguien que lo lee.

> **Ejemplo, como 37signals, la empresa de Basecamp.** Su política de reembolsos es una página pública con casos: cuándo devuelve todo, cuándo una parte, y qué pasa con un producto que se paga por año ([la página](https://37signals.com/policies/refund)). Funciona porque el cliente compra sin miedo y después nadie discute. En Tenshi: escribe la tuya, enlázala desde `/terms` y reembolsa todo o una parte en `/platform/payments`.

**La primera venta.** Dales el enlace de la página de precios a cinco personas que conoces y mira dónde se detiene cada una. Arregla eso, y después anúncialo.

> **Ejemplo, como Basecamp.** Los primeros que lo quisieron fueron los clientes que ya lo veían funcionar en sus propios proyectos ([la historia](https://basecamp.com/about)). Funciona porque quien te conoce perdona lo que falta y te dice la verdad. En Tenshi: un plan de cortesía de un mes para esas cinco personas, a cambio de una llamada.

## 11. Después del lanzamiento

Diez minutos por semana en `/platform/metrics` (`GET /subscriptions/metrics`) te dicen casi todo:

| Número | Qué dice | Si se ve mal |
|---|---|---|
| **MRR**, los ingresos de un mes | Si el negocio crece | Mira los siguientes para saber por qué |
| **Conversión de la prueba** | Cuántas pruebas terminan pagando | La gente no ve el valor a tiempo: mejora los primeros diez minutos antes de tocar el precio |
| **Cancelaciones** (churn), y sus motivos | Cuántos se van, y por qué | `/platform/metrics` agrupa los motivos que eligieron. Escríbeles a los últimos cinco que se fueron |
| **Ingresos** | Lo que se cobró de verdad, sin los reembolsos | Muchos pagos fallidos: pide una segunda tarjeta, revisa `PLANS.RETRY_DAYS` |
| **Márgenes de la IA** (`GET /ai/margins`) | Si un proveedor subió su precio | Actualiza `AI.PRICES` y su `SINCE`; después, la tarifa o los créditos del plan |

Y de vez en cuando:

- **Las transferencias que esperan**, todos los días si vendes así: una persona está esperando su plan.
- **Los precios.** Súbelos para los clientes nuevos cuando nadie diga que es caro. Quien ya paga conserva el suyo.
- **Los precios de la IA**, cada 90 días: `AI.MARGIN.PRICE_REVIEW_DAYS` marca los viejos.
- **Un plan que nadie compra.** Archívalo: una opción menos.

> **Ejemplo, como Buffer.** Publica sus números para todo el mundo, también los ingresos del mes ([su página](https://buffer.com/open)). Y decidió contar a quien se va el día que cancela, no cuando termina el mes pagado, aunque el número se vea peor ([por qué](https://buffer.com/resources/lower-mrr-arr/)). Funciona porque una mala noticia vista a tiempo todavía se puede arreglar. En Tenshi: `/platform/metrics`, todas las semanas.

> **Ejemplo, como Stripe.** Cuando un cliente cancela, su página puede preguntar por qué, con una lista corta: muy caro, falta algo, encontré otro ([cómo](https://docs.stripe.com/customer-management/cancellation-page)). Un clic es más fácil de contestar que una encuesta. En Tenshi: la pregunta ya viene en la cancelación, y las métricas cuentan las respuestas.

> **Ejemplo, como Canva.** Prometió avisarles a sus clientes al menos 60 días antes de cambiar un precio ([la promesa](https://www.canva.com/newsroom/news/pricing-promise/)). Y cerró su plan Teams a clientes nuevos, pero quien lo tenía lo conserva a su precio ([cómo](https://www.canva.com/help/about-canva-teams/)). Funciona porque quien llegó primero no se siente castigado. En Tenshi: archivar un plan o un precio hace lo segundo. El aviso lo escribes tú.

> **Ejemplo, como Cursor: lo que no se hace.** En junio de 2025 cambió la forma de cobrar la IA, porque los modelos nuevos gastan mucho más en un trabajo largo. Lo explicó mal, lo reconoció y devolvió los cobros que nadie esperaba ([su publicación](https://cursor.com/blog/june-2025-pricing)). En Tenshi: actualiza `AI.PRICES`, y avísales a tus clientes en `/platform/notification` **antes** de que un crédito alcance para menos.

La definición de cada número está en [Facturación 3.8](modules/billing.md#38-métricas-de-negocio).

## 12. Dónde leer más

| Quieres | Lee |
|---|---|
| Los modelos con productos reales, y lo que Tenshi no hace | [Modelos de SaaS](SAAS-MODELS.md#5-qué-se-puede-y-qué-no) |
| Lo mismo sin palabras técnicas | [Qué puedes construir con Tenshi](WHAT-YOU-CAN-BUILD.md) |
| Instalarlo paso a paso | [Primeros pasos](GETTING-STARTED.md) |
| Las skills, una por una | [Las skills](SKILLS.md) |
| Cada clave de la configuración | [Configuración](CONFIGURATION.md) |
| Los planes, los pagos, los créditos y la IA en detalle | [Facturación](modules/billing.md), [Pagos](modules/payments.md), [Créditos de IA](modules/credits.md), [IA y agentes](modules/ai-and-agents.md) |
| Ponerlo en un servidor | [Despliegue](DEPLOYMENT.md) |
