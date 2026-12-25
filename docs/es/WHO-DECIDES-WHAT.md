# Quién decide qué: los cuatro niveles

> English: [original](../en/WHO-DECIDES-WHAT.md)
> **Nivel:** principiante  ·  **Tiempo de lectura:** 15 min

Un SaaS tiene muchos interruptores: un módulo, una característica de un plan, un ajuste de una empresa, una elección de
una persona. Esta guía dice **quién** enciende cada uno, para que nadie busque un botón en el lugar equivocado.

**Un ejemplo para tener presente.** Construyes con Tenshi un SaaS para restaurantes. Los webhooks (avisos a otros
sistemas) pasan por cuatro manos antes de que un restaurante los use:

1. **Tú, que construyes el SaaS**, enciendes el módulo en `tenshi-config.json`: desde ahora los webhooks existen.
2. **El super admin** (tú otra vez, manejando el negocio) decide que solo el plan Pro los incluye.
3. **El dueño de un restaurante** con Pro agrega un destino: «cuando llegue un pago, agrega una fila a nuestra hoja de
   cálculo».
4. **Cada persona** elige qué le llega: un mesero apaga los correos de los avisos que no necesita.

## ¿Cuál elijo?

| Quieres… | Nivel | Dónde |
|---|---|---|
| Tener una pieza o no tenerla en absoluto (webhooks, la IA, empresas) | 1, el proyecto | `MODULES` en `tenshi-config.json` |
| Mostrar una pieza primero a algunas personas (una beta) | 1, el proyecto | `FEATURE_FLAGS` |
| Vender una pieza solo en algunos planes, o limitar cuánto | 2, el super admin | Plataforma › Negocio › Planes |
| Que una empresa decida por su equipo (sus roles, su IA, sus integraciones) | 3, una empresa | La página de la empresa |
| Que cada persona elija (idioma, tema, correos) | 4, una persona | Cuenta |

## Los cuatro niveles

| Nivel | Quién | Qué decide | Ejemplo |
|---|---|---|---|
| **1. El proyecto** | Quien construye el SaaS (una persona que programa, o tú con los skills) | Lo que **existe**: los módulos, las feature flags, las piezas de la IA, el tipo de SaaS | «Nuestro SaaS tiene webhooks e IA, y no tiene agencias» |
| **2. El super admin** | El dueño del SaaS, manejando el negocio | Lo que **incluye cada plan**: características, límites, precios, créditos | «Webhooks solo en Pro; 3 destinos como máximo» |
| **3. Una empresa** | Su dueño y sus administradores | Lo que usa **su equipo**: roles, los ajustes de su IA, sus integraciones | «Nuestra IA responde solo con nuestros archivos» |
| **4. Una persona** | Cada persona | **Sus propias** elecciones: idioma, tema, qué avisos le llegan también por correo | «Mándame los pagos por correo, lo demás no» |

Cinco reglas:

1. **Cada nivel solo achica al de arriba.** Un plan no puede incluir lo que el proyecto no tiene; una empresa no puede
   darle a su equipo lo que su plan no incluye.
2. **Apagado en el proyecto quiere decir que no existe.** No está en el menú, ni en la búsqueda de pantallas (Ctrl+K),
   no hay botón, la página queda cerrada y la API responde `404`. Sus datos se quedan en la base de datos, listos para
   cuando se encienda.
3. **La web nunca decide.** Muestra lo que el backend dice que está encendido. `FEATURES` de
   `tenshi-frontend-config.json` solo puede esconder una pieza que el backend ofrece, nunca mostrar una que no tiene.
4. **«No está en tu plan» no es «apagado».** Una pieza que el plan de una empresa no incluye le muestra «Cambiar de
   plan» a su dueño: existe, está a la venta.
5. **Sin empresas, el nivel 3 se salta.** En un SaaS para una persona (`TENANCY.MODE: "single"`), la persona decide lo
   que decidiría una empresa.

### Por qué el super admin no puede encender un módulo

Porque un módulo es código, no un ajuste. Encender uno puede pedir tablas nuevas, las claves de un proveedor (pagos,
correo, un modelo de IA) y reiniciar, y el código de tu SaaS puede depender de que esté o no esté. Por eso lo decide
quien construye el SaaS, con el código, en la configuración. El super admin maneja el negocio sobre lo que existe:
planes, precios, empresas, créditos. Así lo separan también las grandes plataformas: lo que está instalado es una
decisión, lo que paga cada cliente es otra.

El super admin sí puede **ver** qué módulos están encendidos: **Plataforma › Operaciones › Módulos**, solo para ver.
Cada módulo dice si está encendido, desde cuándo, qué necesita y si sus datos se conservan mientras está apagado.

## El inventario de interruptores

Cada módulo, qué enciende y dónde se ve. Cuando un módulo está apagado, nada de la columna «Dónde se ve» está, y sus
rutas responden `404`. Los módulos del núcleo están siempre encendidos, diga lo que diga `MODULES`.

| Interruptor | Qué enciende | Dónde se ve encendido | Su prueba |
|---|---|---|---|
| `MODULES.auth` | Inicio de sesión, sesiones, dos pasos | Páginas de entrada, Cuenta | Siempre encendido |
| `MODULES.config` | Ajustes y la lista de módulos | Plataforma › Operaciones › Módulos | Siempre encendido |
| `MODULES.health` | El chequeo del hosting | En ninguna parte (solo pregunta el hosting) | Siempre encendido |
| `MODULES.users` | Las cuentas | Plataforma › Personas › Usuarios | Siempre encendido; `switches.spec.ts`, «users off» |
| `MODULES.roles` | Roles y permisos | Plataforma › Personas › Roles | Siempre encendido; «roles off» |
| `MODULES.logs` | Los registros de la aplicación | Plataforma › Operaciones › Registros | Siempre encendido |
| `MODULES.audit` | Quién hizo qué | Plataforma › Operaciones › Auditoría | Siempre encendido; «audit off» |
| `MODULES.privacy` | Consentimientos, copia de los datos, borrar la cuenta | Cuenta | Siempre encendido |
| `MODULES.oauth` | Entrar con Google, Microsoft… | Botones de la página de entrada | backend |
| `MODULES.organizations` | Empresas, equipos, invitaciones | Plataforma › Personas › Empresas; la página de la empresa | «organizations off» |
| `MODULES.udc` | Listas de opciones de los formularios | Plataforma › Listas, y dentro de los formularios | backend y web |
| `MODULES.leads` | Los contactos de la página de inicio: quién pidió una demostración o se unió a la lista de espera | El formulario de la página de inicio; Plataforma › Contactos | backend y web |
| `MODULES.notification` | La campana, los avisos, las plantillas | Plataforma › Operaciones › Notificaciones; la campana | «notification off» |
| `MODULES.email` | El envío de correos y los anuncios del super admin | Plataforma › Operaciones › Correo | backend y web |
| `MODULES.document` | PDF como los recibos | Las páginas que los crean | backend |
| `MODULES.cache` | Páginas más rápidas | Plataforma › Operaciones › Caché | backend y web |
| `MODULES.queue` | Tareas en segundo plano | Mis tareas; Plataforma › Operaciones › Tareas en segundo plano | backend y web |
| `MODULES.webhooks` | Avisos a otros sistemas | Empresa › Webhooks; Cuenta › Webhooks sin empresas; Plataforma › Integraciones › Webhooks | backend y web |
| `MODULES.preferences` | Idioma, tema y avisos de cada persona, y los interruptores de funciones | Cuenta; Plataforma › Operaciones › Interruptores de funciones (solo lectura) | backend y web |
| `MODULES.billing` | Planes y suscripciones | Plataforma › Negocio; Suscripción | «billing off» |
| `MODULES.payments` | Cobros, recibos, reembolsos | El pago, los métodos de pago, Plataforma › Negocio › Pagos | backend |
| `MODULES.credits` | Créditos de IA | Créditos; Plataforma › Negocio › créditos | «credits off» |
| `MODULES.ai` | La IA: chat, fuentes, agentes | Espacio de trabajo › IA; la pestaña IA de la empresa; Plataforma › IA | «ai off» |
| `MODULES.rag` | Las fuentes de la IA | Espacio de trabajo › IA › Fuentes | backend |
| `MODULES.prompts` | Instrucciones guardadas de la IA | Plataforma › IA › Prompts | «prompts off» |
| `MODULES.embeddings` | Búsqueda por significado | Plataforma › IA › Búsqueda | backend |
| `MODULES.vector` | Bibliotecas grandes de búsqueda | En ninguna parte (almacenamiento) | backend |
| `MODULES.semantic` | Respuestas de la IA reutilizadas | En ninguna parte (ahorra créditos) | backend |
| `MODULES.reports` | Reportes | Espacio de trabajo › Reportes | «reports off» |
| `MODULES.schedules` | Trabajo que la IA hace sola | Espacio de trabajo › Programado | «schedules off» |
| `MODULES.uploads` | Subidas e importaciones | La bandeja de subidas; Importar en las listas; Plataforma › Operaciones › Archivos | backend y web |
| `MODULES.mcp` | Conecta tu IA (Claude Desktop, Cursor…) y las herramientas de IA de los agentes | Cuenta › Conecta tu IA; Empresa › Conecta tu IA (su interruptor); Plataforma › Integraciones › Herramientas de IA | backend y web |
| `MODULES.openapi` | La documentación de la API | `/docs` para quien programa | backend |
| `MODULES.customer_chat` | El chat para los clientes de cada empresa | La página de la empresa › Chat para tus clientes; el chat en su sitio web | backend y web |

«backend» en la columna de la prueba quiere decir que las pruebas del backend cierran sus rutas
(`test/unit/ModuleRegistry.test.ts`); un nombre entre comillas es una prueba de la web (`e2e/switches.spec.ts`) que
apaga el módulo y revisa el menú, la búsqueda de pantallas y la página.

Los demás interruptores:

| Interruptor | Nivel | Qué hace | Más detalle |
|---|---|---|---|
| `TENANCY.*` | 1, el proyecto | El tipo de SaaS: una persona, equipos, agencias | [Modelos de SaaS](SAAS-MODELS.md) |
| `FEATURE_FLAGS.<nombre>` | 1, el proyecto | Una pieza para algunos roles, algunas personas, un porcentaje o algunos planes | [Configuración](CONFIGURATION.md#feature_flags) |
| `AI.FEATURES.<PIEZA>` | 1, el proyecto | Cada pieza de la IA: chat, agentes, compartir… | [Configuración](CONFIGURATION.md) |
| `AI.MEMORY.MODE` | 1, el proyecto | Si la IA puede recordar cosas entre conversaciones: `off`, `explicit` (solo cuando se lo piden) o `automatic` | [IA y agentes](modules/ai-and-agents.md) |
| `FEATURES` de la web | 1, el proyecto | Esconde una pieza en la web (nunca muestra una que el backend no tiene) | Los docs de la web |
| Lo que incluye un plan | 2, el super admin | Características y límites de cada plan, como `webhooks` y `customer_chat` | Plataforma › Negocio › Planes |
| Ajustes de una empresa | 3, una empresa | Roles, IA, integraciones, marca | La página de la empresa |
| Su gente usa la memoria de la IA | 3, una empresa | Deja que su gente use la memoria, o no (`ai.knowledge`) | Empresa › IA |
| Sus webhooks | 3, una empresa | A dónde van sus eventos, cuáles, pausarlos o borrarlos (`webhook.manage`) | Empresa › Webhooks |
| Su chat para clientes | 3, una empresa | Encendido o apagado, qué puede leer, sus sitios web y su límite del mes (`ai.customer_chat`) | Empresa › Chat para tus clientes |
| Su gente conecta su propia IA | 3, una empresa | Apaga de una vez las llaves de IA de toda su gente (`mcp.organization`) | Empresa › Conecta tu IA |
| Preferencias | 4, una persona | Idioma, tema, avisos | Cuenta |
| Lo que la IA recuerda | 4, una persona | Apagado al empezar; cada persona lo enciende, ve, cambia y borra lo que guarda, y puede dejar un chat privado | Cuenta › Lo que la IA recuerda |

## Cómo se comprueba

- **Una prueba por interruptor:** la web apaga cada módulo y revisa que no esté en el menú ni en Ctrl+K, y que su página
  quede cerrada (`e2e/switches.spec.ts`). El backend revisa que las rutas de un módulo apagado respondan `404`.
- **El inventario no se puede quedar atrás:** una prueba del backend falla cuando un módulo no tiene su fila en esta
  guía (`test/unit/SwitchesInventory.test.ts`), y una prueba de la web falla cuando una entrada del menú no dice su
  módulo (`src/features/switches.test.ts`).
