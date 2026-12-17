# Arma tu SaaS y véndelo: de cero a la primera venta

> English: [original](../en/BUILD-AND-SELL.md)
> **Nivel:** principiante  ·  **Tiempo de lectura:** 30 min

Tienes una idea y la quieres vender. Esta guía dice **qué opciones elegir para tu caso**, en qué orden hacer el trabajo, qué hace el dueño de la plataforma el primer día y qué revisar antes de cobrar dinero de verdad.

Decide y ordena. No repite las otras guías: cada paso te lleva a la que tiene el detalle.

> **Si eres un agente de IA** y la persona pregunta «¿cómo armo un SaaS de X con Tenshi?», «¿qué configuración necesito?», «¿qué planes ofrezco?» o «¿cómo lo vendo?»: haz las cuatro preguntas de la [sección 1](#1-cuatro-preguntas-deciden-casi-todo) (solo las que no haya respondido), recomienda **una** configuración con su porqué, a partir del ejemplo más parecido de la [sección 4](#4-cuatro-ejemplos-completos), y sigue el orden de la [sección 2](#2-el-orden-del-trabajo). La skill `tenshi-advisor` (`.claude/skills/tenshi-advisor/SKILL.md`) hace justo esto.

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
| 1 | Instalar, y crear el super admin | `tenshi-init` | `npm run tenshi init` | `GET /health` responde e inicias sesión |
| 2 | Elegir la forma (la pregunta el instalador) | `tenshi-saas-shape` | `npm run tenshi config set` | Puedes decir quién entra y quién paga |
| 3 | Construir lo que hace distinto a tu producto, y cobrar su límite | `tenshi-feature` | `npm run tenshi generate` | El plan gratis se detiene en su límite |
| 4 | Planes, precios, cupones y paquetes | `tenshi-billing-setup` | `npm run tenshi plans -- apply --file=plans.json` | La página de precios los muestra |
| 5 | El proveedor de pagos, con claves de prueba | `tenshi-payments-setup` | `npm run tenshi config set` | Una compra de prueba termina con un recibo |
| 6 | La IA, si la usas | `tenshi-ai-setup` | `npm run tenshi config set` | `GET /ai/margins` no muestra nada bloqueado |
| 7 | Los idiomas de tus clientes | `tenshi-languages` | `npm run tenshi config set` | Los correos llegan en el idioma de cada persona |
| 8 | Prender o apagar un módulo, cuando lo necesites | `tenshi-module` | `npm run tenshi module status` | |
| 9 | Revisar todo | `tenshi-verify` | `npm run tenshi config check` | No hay problemas |
| 10 | Salir a producción | | [sección 10](#10-salir-a-producción-la-lista) | Compras tu propio plan con una tarjeta de verdad, y lo reembolsas |

Las pantallas (la página de precios, el pago, la zona de la plataforma) son de **Tenshi Web**, otro repositorio con sus propias skills. Lee los planes, los proveedores y los idiomas del backend, así que un cambio aquí se ve allá.

Todo `npm run tenshi config set` y todo `plans -- apply` acepta `--dry-run`: muestra qué cambiaría y no escribe nada. Úsalo primero, siempre. En Windows, corre los comandos de esta guía en Git Bash: PowerShell les quita las comillas a los valores y parte las listas.

## 3. Elige la forma

La forma dice de quién es la cuenta y quién paga. Es la elección más importante, y la puedes cambiar después sin perder datos ([cómo](PRODUCT-SHAPES.md#9-cambiar-la-forma-después)).

| Tu SaaS es así | Elige | Qué enciende |
|---|---|---|
| Una persona lo usa y paga sola: un registro de hábitos, una aplicación de notas, un curso | `personal` | `TENANCY.MODE=single` |
| Paga una empresa y su equipo trabaja junto: un CRM, una mesa de ayuda, un gestor de proyectos | `team` | `TENANCY.MODE=multi`, `TENANCY.SIGNUP_CREATES_ORGANIZATION=true`, `TENANCY.SEATS=true` |
| Lo mismo, y también lo compra una persona sola: facturas para independientes y para tiendas | `team-solo` | Lo mismo que `team`, y un plan con el límite `members: 1` |
| Tu cliente atiende a otros clientes, y **esos clientes entran** a un espacio propio | `agency` | Lo mismo que `team`, con `TENANCY.SUB_ACCOUNTS=true` |
| Tu cliente lleva muchas marcas o tiendas, y nadie de ellas entra | `team`, y una tabla tuya | El límite `brands` del plan, que se cobra con `requireQuota("brands", 1)` |
| Una herramienta para tu propia empresa: no se vende nada | `personal` | El atajo `basic` del instalador, sin planes ni pagos |

**¿Cuál elijo?** La más sencilla que alcance para tus primeros diez clientes. Entre `agency` y una tabla de marcas hay una sola pregunta: ¿alguien de esa marca entra? Si no, la tabla es la mitad del trabajo.

Los productos reales de cada forma, con lo bueno y lo malo de cada una, están en [Modelos de SaaS](SAAS-MODELS.md#2-los-cinco-modelos).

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

Cuando tengas más clientes, enciende un proveedor de tarjetas **junto al** manual. Cada cliente elige, y nadie tiene que cambiar.

## 5. El super admin

El super admin eres **tú**: la cuenta que maneja la plataforma. No es un cliente: no compra ningún plan, y con empresas no necesita una propia.

### Cómo se crea

1. El instalador pide el correo y una contraseña oculta. Si dejas la contraseña vacía, la escribes tú en `.env`, como `TENSHI_SUPER_ADMIN_PASSWORD`.
2. `npm run setup` (`npm run setup:prod` en el servidor, después del build) crea la cuenta cuando **no existe**. Nunca cambia una que ya existe, así que editar `.env` después no cambia la contraseña.
3. Nadie llega a super admin registrándose. Solo un super admin le da ese rol a otra cuenta.

Usa un correo que controle tu negocio, no uno con el que también quieras probar el producto. Para ver lo que ve un cliente, registra otra cuenta.

### Qué ve y qué hace

| Pantalla de Tenshi Web | Para qué sirve |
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

### El primer día

- [ ] Inicia sesión y **cambia la contraseña** que escribiste en el instalador.
- [ ] Activa la verificación en dos pasos y guarda sus códigos de recuperación en un lugar seguro. Para que sea obligatoria en este rol: `npm run tenshi config set -- TWO_FACTOR.REQUIRED_ROLES=super_admin` (el instalador ya escribió `TENSHI_TWO_FACTOR_ENCRYPTION_KEY` en `.env`).
- [ ] Dale el rol a una **segunda cuenta**, de alguien de confianza (`/platform/users`, o `PUT /users/:id/role`). Si pierdes el acceso a la tuya, la plataforma sigue teniendo dueño. Tenshi nunca permite quedar sin ningún super admin.
- [ ] Para quien solo te ayuda, crea un rol más pequeño (`/platform/roles/new`). Para aprobar transferencias necesita `payment.get_all` y `payment.update`, y nada más.
- [ ] Escribe quién vende, para los recibos: `PAYMENTS.RECEIPTS.SELLER.LEGAL_NAME`, `.TAX_ID`, `.ADDRESS` y `.EMAIL`.
- [ ] Aplica tu `plans.json` y mira la página de precios sin iniciar sesión.
- [ ] **Compra como un cliente**: otra cuenta, el proveedor de prueba, el plan más barato. Busca ese pago en `/platform/payments` y reembólsalo.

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

### 6.2 Las formas de pagar

Un plan puede tener varios precios. La página de precios los agrupa, y el cliente elige cada cuánto paga.

| El cliente paga | En `plans.json` | Úsalo cuando |
|---|---|---|
| Cada mes | `"type": "recurring", "interval": "month"` | Siempre: es el sí más fácil |
| Cada 3 o 6 meses | `"type": "recurring", "interval": "month", "interval_count": 6` | Tus clientes piensan en trimestres o en temporadas |
| Cada año | `"type": "recurring", "interval": "year"` | Siempre, junto al mensual, con un descuento |
| Varios meses en un solo pago, sin renovar | `"type": "prepaid", "interval": "month", "period_count": 6` | Transferencia, o clientes que no quieren cobros automáticos |
| Una vez, para siempre | `"type": "lifetime"` | Una oferta de lanzamiento con pocos cupos. Ese cliente te cuesta dinero todos los años. No puede dar créditos de un modelo de IA de pago |
| Por cada persona | `"per_seat": true` en un precio recurrente o prepagado | Cada persona nueva le saca provecho. Necesita empresas y `TENANCY.SEATS` |

**¿Cuál elijo?** Por mes y por año. Dos precios alcanzan para casi todos, y es el estándar de la industria. Agrega 6 meses solo si tus clientes lo piden.

Quien ya paga conserva el precio que tiene. Cuando lo cambias, el precio viejo se archiva y solo los clientes nuevos ven el nuevo. El detalle está en [Facturación 3.14](modules/billing.md#314-los-planes-en-un-archivo-plans-apply-y-plans-export-21u) y [por persona en la 3.12](modules/billing.md#312-cobro-por-asiento-21r).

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

### 8.3 Quién paga, y qué pasa al final

| Decisión | Recomendado | Clave |
|---|---|---|
| Créditos en el plan, paquetes, o los dos | Los dos: el plan para el uso normal, los paquetes para el resto | `credits` en el plan y `credit_packs` |
| Se acaban los créditos | Un paquete, o un paquete que se compra solo | `CREDITS.AUTO_TOP_UP.ENABLED=true` (por defecto) |
| Usar ahora y pagar al final del mes | No, hasta que tus clientes sean empresas con una tarjeta guardada | `CREDITS.OVERAGE.ENABLED=false` (por defecto) |
| Lo que sobra al final del mes | Se pierde. Los créditos de un paquete duran 12 meses | `CREDITS.ROLLOVER=false`, `CREDITS.PACK_EXPIRY_MONTHS=12` |
| IA en la prueba | Un presupuesto pequeño en dólares: con 1.00, una prueba da 250 créditos del modelo de ejemplo | `CREDITS.TRIAL_AI_BUDGET_USD=1` (con 0, el valor por defecto, no da IA de pago) |
| Un cliente gratis que compra un paquete | Puede usar los modelos de pago con esos créditos | `AI.FREE_PLAN_PAID_MODELS=packs` (por defecto) |

### 8.4 La búsqueda en la web

Por defecto la IA no busca en la web (`AI.WEB.PROVIDER=none`). `wikipedia` es gratis y no necesita clave, solo un contacto en `AI.WEB.CONTACT`; no tiene noticias ni precios. Una búsqueda de pago encuentra respuestas de hoy, y cada una te cuesta dinero. Su precio en créditos es la acción `ai.web_search`, y mientras ese precio no cubra el costo, la búsqueda queda apagada.

**¿Cuál elijo?** `wikipedia` o nada para empezar. Una de pago cuando tus clientes preguntan por cosas de hoy. La tabla con todas las búsquedas está en [IA y agentes](modules/ai-and-agents.md).

Mira `GET /ai/margins` (o `/platform/ai`) después de cada cambio. El detalle está en [Créditos de IA](modules/credits.md).

## 9. Los idiomas

Tenshi trae cinco: inglés, español, portugués de Brasil, chino simplificado y japonés. **¿Cuáles elijo?** Solo aquellos en los que puedes contestarle a un cliente: cada uno es un texto más que hay que mantener bien.

```bash
npm run tenshi config set -- PREFERENCES.LANGUAGES=en,es SERVER.DEFAULT_LANGUAGE=es --dry-run
npm run tenshi email preview
```

Los nombres de tus planes, paquetes y acciones van en cada idioma con `translations` en `plans.json`. El segundo comando escribe todos los correos en una carpeta para que los leas. Mira [Idiomas](modules/i18n.md).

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

**La primera venta.** Dales el enlace de la página de precios a cinco personas que conoces y mira dónde se detiene cada una. Arregla eso, y después anúncialo.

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

La definición de cada número está en [Facturación 3.8](modules/billing.md#38-lo-que-la-fase-21o-agregó-a-la-facturación-métricas-de-negocio).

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
