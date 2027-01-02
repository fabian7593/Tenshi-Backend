# Las skills: configura tu SaaS respondiendo preguntas

> English: [English version](../en/SKILLS.md)
> **Nivel:** principiante  ·  **Tiempo de lectura:** 8 min

Una **skill** es una receta que sigue un agente de IA (Claude Code, o cualquier herramienta que lea `.claude/skills/`). Tú dices qué quieres con tus palabras. La skill te hace **una pregunta a la vez**, con una recomendación y su porqué, y después un **script** de Tenshi escribe el resultado. Nunca editas la configuración a mano, y gasta pocos tokens, porque el agente ejecuta un comando en vez de reescribir archivos.

## Contenido

- [Instala el plugin](#instala-el-plugin)
- [1. Qué skill para qué](#1-qué-skill-para-qué)
- [2. El orden en un proyecto nuevo](#2-el-orden-en-un-proyecto-nuevo)
- [3. Qué pregunta cada una y qué escribe](#3-qué-pregunta-cada-una-y-qué-escribe)
- [4. Un ejemplo](#4-un-ejemplo)
- [5. Lo mismo sin un agente](#5-lo-mismo-sin-un-agente)
- [6. Lo que nunca hacen](#6-lo-que-nunca-hacen)
- [7. Dónde leer más](#7-dónde-leer-más)

## Instala el plugin

Las skills vienen en un **plugin** de Claude Code, así que puedes empezar antes de tener un proyecto. Tres cosas tienen que estar antes en tu computadora: **Node.js 22.13 o más nuevo**, **Git** y una **base de datos corriendo**, con un usuario para Tenshi ([cuál, y un ejemplo de cada una](DATABASES.md)).

En una carpeta vacía, abre Claude Code y escribe estas dos líneas:

```text
/plugin marketplace add fabian7593/Tenshi-Backend
/plugin install tenshi@tenshi
```

Después di qué quieres: **«quiero un SaaS para barberías»**. La skill `tenshi-new` pregunta qué vendes y a quién, el nombre, la carpeta, y **si quieres también la web de Tenshi o solo el backend** y, con la web, si quieres una página de inicio. Descarga las dos partes, las instala y te acompaña hasta que inicias sesión.

**¿Con la web o solo el backend, cuál elijo?** La web, salvo que tengas una razón. Ya trae hechos el inicio de sesión, las empresas y sus equipos, los planes y los pagos, el chat de IA y el área de administración, en cinco idiomas, y un script escribe las pantallas de cada tabla nueva. Elige solo el backend cuando ya tienes una web o una app, o tu equipo quiere escribir la suya. Ejemplo: una empresa de entregas con su propia app móvil necesita la API y el cliente de TypeScript, no otra web. La web se puede agregar después.

**¿Necesito una página de inicio?** Sí, cuando le vendes a gente que todavía no te conoce: dice qué vendes antes de que alguien inicie sesión, y la skill recomienda uno de cuatro tipos (crean su cuenta, piden una demostración, prueban una IA o entran a una lista de espera). No, cuando el SaaS es para tu propia empresa o ya tienes un sitio web. También se puede agregar después.

Si elegiste la web, instala también su plugin:

```text
/plugin install tenshi-frontend@tenshi
```

| Plugin | Qué trae |
|---|---|
| `tenshi` | Las skills de esta página: empezar, configurar, construir, comprobar |
| `tenshi-frontend` | Las skills de la web: contrato, funciones, pantallas, la landing, revisión y una comprobación en el navegador ([Tenshi Frontend](https://github.com/fabian7593/Tenshi-Frontend)) |

Un proyecto descargado con Git ya trae su propia copia de las skills en `.claude/skills/`. Dentro del proyecto usa esas: son las de tu versión. El plugin es para empezar, y para una sesión abierta en la carpeta que contiene las dos partes; ahí sus skills llevan primero el nombre del plugin (`/tenshi:tenshi-new`). Para traer una versión nueva: `/plugin marketplace update tenshi`.

## 1. Qué skill para qué

| Quieres | Skill | Quién lo escribe |
|---|---|---|
| Saber qué opciones le sirven a tu caso, qué planes ofrecer y cómo vender | `tenshi-advisor` | nada: recomienda y llama a las demás |
| Empezar desde una idea, en una carpeta vacía: con la web o solo el backend | `tenshi-new` | Git, y los instaladores de las dos partes |
| Instalar un proyecto que ya está descargado | `tenshi-init` | `npm run tenshi init` |
| Decidir el modelo de tu SaaS: una persona, equipos, agencias; la marca de cada empresa | `tenshi-saas-shape` | `npm run tenshi config set` |
| Planes, precios, prueba, cupones, créditos, en cada idioma | `tenshi-billing-setup` | `npm run tenshi plans apply` |
| Cobrar con Stripe, PayPal, Tilopay o una transferencia | `tenshi-payments-setup` | `npm run tenshi config set` |
| La IA: qué piezas, qué modelos, quién la paga, qué puede usar un plan gratis | `tenshi-ai-setup` | `npm run tenshi config set` |
| Elegir los idiomas | `tenshi-languages` | `npm run tenshi config set` |
| Una función nueva: tablas, endpoints, permisos | `tenshi-feature` | `npm run tenshi generate` |
| Prender o apagar un módulo | `tenshi-module` | `npm run tenshi module` |
| Un boletín de novedades, o entrar con Google | `tenshi-module` | `npm run tenshi config set` |
| Comprobar que todo está bien | `tenshi-verify` | nada: corre las revisiones |
| Pasar tu proyecto a una versión nueva | `tenshi-upgrade` | las migraciones |

No tienes que recordar los nombres. Di «quiero cobrar por persona» o «lo quiero como GoHighLevel», y el agente elige la skill.

**¿Cuál elijo, una skill o el comando?** La skill cuando todavía no sabes qué quieres: explica, da ejemplos de productos reales y recomienda. El comando cuando ya lo sabes: es más rápido ([sección 5](#5-lo-mismo-sin-un-agente)). Los dos escriben lo mismo.

## 2. El orden en un proyecto nuevo

Si todavía no tienes nada, empieza con `tenshi-new`: descarga el proyecto y llama a las de abajo.

Si no estás seguro de lo que necesitas, empieza con `tenshi-advisor`: hace cuatro preguntas como mucho, recomienda una configuración con su porqué y llama a las demás en orden. Sigue la guía [Arma tu SaaS y véndelo](BUILD-AND-SELL.md).

Si ya lo sabes, `tenshi-init` es la única que llamas. Ella llama a las demás, en este orden:

1. El atajo (Basic, SaaS, SaaS con IA) y la base de datos.
2. `tenshi-saas-shape`: quién inicia sesión y quién paga. Su respuesta va al instalador.
3. El instalador escribe la configuración, tú escribes tus contraseñas en `.env`, y `npm run setup` crea las tablas.
4. `tenshi-billing-setup`, si vendes planes.
5. `tenshi-payments-setup`, si cobras.
6. `tenshi-ai-setup`, si el proyecto tiene IA.
7. `tenshi-languages`.
8. `tenshi-verify`.

Puedes dejar cualquiera para después: un proyecto nuevo ya trae planes de ejemplo, un proveedor de pagos de prueba y cinco idiomas. Cada una también funciona sola, meses después, cuando cambias de idea.

## 3. Qué pregunta cada una y qué escribe

| Skill | Qué pregunta | Qué cambia |
|---|---|---|
| `tenshi-saas-shape` | ¿Quién inicia sesión? ¿Quién paga? ¿Cada cliente ve su marca, o usa su propio dominio? | `TENANCY.MODE`, `SEATS`, `SUB_ACCOUNTS`, `SUB_ACCOUNT_BILLING`, `ORG_BRANDING`, `CUSTOM_DOMAINS` |
| `tenshi-billing-setup` | ¿Qué crece cuando un cliente crece? ¿Por tamaño o por persona? ¿Plan gratis o prueba? ¿Algo te cuesta dinero cada vez? | Los planes, precios, límites, cupones y paquetes de la base de datos, y `PLANS.*` |
| `tenshi-payments-setup` | ¿Dónde está registrada tu empresa? ¿Cómo pagan tus clientes? | `PAYMENTS.*`. Las claves las escribes tú en `.env` |
| `tenshi-ai-setup` | ¿El proyecto usa IA? ¿Qué hace? ¿Con qué modelos? ¿Quién la paga? ¿Qué pasa cuando se acaban los créditos? ¿Un plan gratis puede usar los modelos de pago con créditos comprados? | `MODULES.ai`, `AI.FEATURES`, `AI.PLAN_FEATURES`, `AI.TIERS`, `AI.FREE_PLAN_PAID_MODELS`, `CREDITS.*`. Las claves de los proveedores las escribes tú en `.env` |
| `tenshi-languages` | ¿Dónde están tus primeros clientes? | `PREFERENCES.LANGUAGES`, `SERVER.DEFAULT_LANGUAGE`, `PAYMENTS.RECEIPTS.FONTS` |

Las cinco trabajan igual: leen lo que tienes, preguntan, **muestran qué cambiaría** (`--dry-run`), esperan tu sí, escriben y terminan con `tenshi-verify`. Al final te dicen qué falta en la web, que tiene sus propias skills.

## 4. Un ejemplo

> **Tú:** Quiero algo como Zapier, pero no sé cómo cobrar.
>
> **Agente:** ¿Qué crece cuando un cliente crece? En Zapier son las tareas de cada mes. Te recomiendo eso: un límite por plan se entiende fácil.
>
> **Tú:** Sí, automatizaciones al mes.
>
> **Agente:** ¿Plan gratis o prueba? Si un cliente gratis casi no te cuesta y trae a otros, gratis, como Slack. Si cada uno te cuesta dinero, una prueba, como Shopify. Tus automatizaciones son baratas: te recomiendo el plan gratis, y 14 días de prueba en el de pago.
>
> **Tú:** Los dos.
>
> **Agente:** Esto es lo que cambiaría:

```text
Tenshi plans apply: plans.json
  + plan free: "Free", the default plan, automations_per_month 100
  + plan pro: "Pro", automations_per_month 5000
  + price of pro: 19.00 USD every month, 14 days of trial
Dry run: 3 change(s), nothing was written.
```

> **Agente:** ¿Lo escribo?

## 5. Lo mismo sin un agente

Los scripts son comandos normales. No abren el `.env` para mostrarlo, dicen qué cambia y rechazan un error antes de escribir.

```bash
npm run tenshi config get -- TENANCY                                # lo que tiene hoy un grupo
npm run tenshi config set -- TENANCY.SEATS=false --dry-run          # el antes y el después, y no se escribe nada
npm run tenshi config set -- --env=prod PLANS.GRACE_DAYS=5          # escribe tenshi-config.prod.json y guarda una copia

npm run tenshi plans -- export --file=plans.json                    # los planes de la base de datos, en un archivo
npm run tenshi plans -- apply --file=plans.json --dry-run           # qué cambiaría
npm run tenshi plans -- apply --file=plans.json                     # todo o nada
```

Todo sobre los dos primeros está en [Configuración](CONFIGURATION.md#cambiar-una-clave-con-un-comando), y sobre los planes en [Cobros 3.14](modules/billing.md#314-los-planes-en-un-archivo-plans-apply-y-plans-export).

## 6. Lo que nunca hacen

- **Nunca piden, leen ni escriben un secreto.** Las contraseñas y las claves las escribes tú en `.env`. Si un archivo de planes o una clave tiene algo que parece uno, el script lo rechaza y no lo repite.
- **Nunca borran.** Un plan que alguien paga se archiva y ese cliente lo conserva; un interruptor apagado conserva sus datos.
- **Nunca escriben sin mostrarlo antes** y esperar tu sí.
- **Nunca hacen el trabajo de la web.** Tenshi Frontend tiene sus propias skills para los colores, los textos y la página de inicio.

**¿Es estándar en la industria?** Las preguntas que terminan en archivos, sí: lo hacen `npm init` y los asistentes de los proveedores de nube. La diferencia es quién pregunta, un agente que entiende «como Slack», y quién escribe, un script con pruebas.

## 7. Dónde leer más

- Qué opciones elegir y cómo vender: [Arma tu SaaS y véndelo](BUILD-AND-SELL.md).
- Los modelos con ejemplos reales: [Modelos de SaaS](SAAS-MODELS.md).
- Cómo trabajar con un agente, y una sesión completa: [Trabajar con Claude](WORKING-WITH-CLAUDE.md).
- Los idiomas: [Idiomas](modules/i18n.md).
- Claves de prueba y webhooks, proveedor por proveedor: [Pagos en sandbox](PAYMENTS-SANDBOX.md).
