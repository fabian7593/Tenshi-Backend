[![Tenshi](https://raw.githubusercontent.com/fabian7593/Tenshi/main/00_external_information/imgs/tenshi_background.png)](https://github.com/fabian7593/Tenshi-Backend)

# Tenshi

**Tenshi: the AI SaaS framework**

*Un backend de TypeScript de código abierto con todo lo que necesita un SaaS (inicio de sesión, roles, facturación, multi-tenant, archivos) y la IA incluida (créditos, agentes, RAG), en módulos que activas o desactivas.*

[English](README.md) · **Español**

[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/fabian7593/Tenshi-Backend)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Sitio web](https://img.shields.io/badge/sitio%20web-docs%20y%20curso-1f6feb)](https://fabian7593.github.io/Tenshi-Website/es/)

**Sitio web:** todas las guías del backend y del front end, y el curso, en español y en inglés, con buscador: [fabian7593.github.io/Tenshi-Website](https://fabian7593.github.io/Tenshi-Website/es/)

## Qué es Tenshi
Tenshi es un framework de backend de código abierto para **TypeScript, Express y TypeORM**. Te da una arquitectura en capas y las piezas que toda API seria necesita (autenticación, roles, facturación, IA, archivos, cola de trabajos), para que escribas solo tus reglas de negocio.

## Por qué usarlo
- **Todo incluido:** inicio de sesión, 2FA, roles y permisos, multi-tenant, facturación, pagos, créditos de IA, caché, subida de archivos y más; cada uno es un módulo que activas o desactivas.
- **Seguro por defecto:** pagos sin cobros dobles, aislamiento entre organizaciones que falla cerrado, webhooks firmados, guardrails (barreras de seguridad) para la IA.
- **Primero el generador:** un solo comando escribe un módulo completo (entidad, migración, servicio, rutas, pruebas, OpenAPI).
- **Hecho para la IA:** agentes que se reanudan, RAG, servidor y cliente MCP, prompts y evaluaciones.
- **Fácil de aprender:** cada guía explica qué es, por qué y cómo, con respuestas reales y preguntas de entrevista.
- **Hecho para crecer:** tu código vive en `src/` y el framework en `tenshi/`; actualizas sin dolor de cabeza con los merges.

**Nuevo en la 2.5:** [el boletín](docs/es/modules/notifications-and-email.md#33-el-boletín-novedades-solo-para-quien-dice-que-sí), con novedades solo para quien dice que sí, y un servidor que sigue respondiendo con muchos pagos o registros en el mismo momento. Cada versión está en el [changelog](CHANGELOG.md).

## Inicio rápido con Claude Code
En una carpeta vacía:
```text
/plugin marketplace add fabian7593/Tenshi-Backend
/plugin install tenshi@tenshi
```

Después di **«quiero un SaaS para ...»**. Hace unas pocas preguntas cortas (también si quieres la web de Tenshi, que es lo recomendado, o solo este backend), descarga e instala todo, e inicias sesión. Para la web, además, `/plugin install tenshi-frontend@tenshi`. Más: [Las skills](docs/es/SKILLS.md#instala-el-plugin).

## Inicio rápido (3 pasos)
```bash
# 1. Clona
git clone https://github.com/fabian7593/Tenshi-Backend.git my-app
cd my-app
npm ci

# 2. Instala el proyecto: elige un atajo (Básico, SaaS, SaaS con IA, o uno por uno),
#    y escribe una configuración pequeña, un archivo por entorno, la base de datos y el super administrador
npm run tenshi init

# 3. Arranca
npm run dev
```
Compruébalo: `curl http://localhost:3000/health`. Necesitas Node.js 22.13+ y MariaDB 11.7+ (o MySQL 8+, PostgreSQL 14+ o SQL Server 2022+: [cuál elegir](docs/es/DATABASES.md)). Pasos completos: [Primeros pasos](docs/es/GETTING-STARTED.md). Para CI/CD: `npm run tenshi config check -- --env=staging` (nombres, nunca valores). Para un LLM: `npm run tenshi map` escribe `.tenshi/map.md`, todo el proyecto en un archivo para leer primero.

## Los módulos
| Módulo | Qué hace | Guía |
|---|---|---|
| `auth`, `oauth`, `users` | Registro (con la casilla de las novedades, si la quieres), inicio de sesión, sesiones JWT, OAuth | [Autenticación](docs/es/modules/auth.md) |
| `auth` (2FA) | Códigos TOTP y códigos de recuperación | [2FA](docs/es/modules/two-factor.md) |
| `roles` | Roles, permisos, niveles | [Roles y permisos](docs/es/modules/roles-and-permissions.md) |
| `organizations` | Organizaciones multi-tenant | [Multi-tenant](docs/es/modules/multi-tenant.md) |
| `billing` | Planes, suscripciones, cupones | [Facturación](docs/es/modules/billing.md) |
| `payments` | Stripe, PayPal, Tilopay, manual; conciliación | [Pagos](docs/es/modules/payments.md) |
| `credits` | Billetera de créditos de IA y ledger (libro de movimientos) | [Créditos de IA](docs/es/modules/credits.md) |
| `cache` | Caché en memoria o Redis, ETag | [Caché](docs/es/modules/cache.md) |
| `queue` | Trabajos durables y cron | [Cola y trabajos](docs/es/modules/queue-and-jobs.md) |
| `ai` | Proveedores de IA, chat, agentes reanudables | [IA y agentes](docs/es/modules/ai-and-agents.md) |
| `embeddings`, `rag`, `semantic`, `vector` | Vectores, búsqueda híbrida, respuestas con citas | [Embeddings y RAG](docs/es/modules/embeddings-and-rag.md) |
| `ai` (guardrails) | Protecciones del OWASP LLM Top 10 | [Guardrails](docs/es/modules/guardrails.md) |
| `mcp` | Servidor y cliente MCP | [MCP](docs/es/modules/mcp.md) |
| `reports` | Preguntas a los datos en palabras, tableros, Excel, PDF y PowerPoint | [Reportes](docs/es/modules/reports.md) |
| `schedules` | Tareas de la IA y tableros que corren solos, como cada persona | [Programados](docs/es/modules/schedules.md) |
| `customer_chat` | Un chat en el sitio web de cada empresa que responde a sus clientes con los archivos de la empresa | [Chat para clientes](docs/es/modules/customer-chat.md) |
| `leads` | Los contactos de la página de inicio: quién pidió una demostración o se unió a la lista de espera | [Contactos](docs/es/modules/leads.md) |
| `prompts` | Prompts con versiones, A/B, evaluaciones | [Prompts y evaluaciones](docs/es/modules/prompts-and-evals.md) |
| `webhooks` | Webhooks salientes firmados | [Webhooks](docs/es/modules/webhooks.md) |
| `uploads`, `document` | Subidas reanudables (tus), descargas, CSV, texto de PDF | [Subida de archivos](docs/es/modules/uploads.md) |
| `openapi` | OpenAPI, Swagger, Postman, cliente TypeScript | [OpenAPI](docs/es/modules/openapi-and-generator.md) |
| `audit`, `logs` | Registro de auditoría y logs | [Auditoría y logs](docs/es/modules/audit-and-logs.md) |
| `privacy` | Exportación de datos y borrado de cuenta | [Privacidad](docs/es/modules/privacy.md) |
| `notification`, `email` | Avisos, proveedores de correo, anuncios y el boletín | [Notificaciones y correo](docs/es/modules/notifications-and-email.md) |
| `config`, `health`, `preferences`, `udc` | Ajustes, flags, chequeos de salud, listas dinámicas | [Plataforma](docs/es/modules/platform.md) |
| Idiomas | Correos, recibos, avisos y permisos en `en`, `es`, `pt-BR`, `zh-CN` y `ja` | [Idiomas (i18n)](docs/es/modules/i18n.md) |

## ¿A dónde voy ahora?
- **Armar tu SaaS y venderlo** (qué opciones elegir, los planes, la primera venta): [Arma tu SaaS y véndelo](docs/es/BUILD-AND-SELL.md)
- **Saber qué puedes vender con esto** (no hace falta programar): [Qué puedes construir con Tenshi](docs/es/WHAT-YOU-CAN-BUILD.md)
- **Elegir tu modelo de SaaS** (por persona, equipo, agencia) y cómo cobrar: [Modelos de SaaS](docs/es/SAAS-MODELS.md)
- **Empezar a construir:** [Primeros pasos](docs/es/GETTING-STARTED.md)
- **Elegir la forma de tu producto** (SaaS normal o SaaS con empresas): [Elige la forma de tu producto](docs/es/PRODUCT-SHAPES.md)
- **Aprender paso a paso:** [Ruta de aprendizaje](docs/es/LEARNING-PATH.md)
- **Entender el diseño:** [Arquitectura](docs/es/ARCHITECTURE.md)
- **Escribir código a la manera de Tenshi:** [Convenciones](docs/es/CONVENTIONS.md)
- **Todo lo demás:** [Índice de la documentación](docs/es/README.md)
- **¿Vienes de la 1.x?** [Actualizar](docs/es/UPGRADING.md)
- **¿Trabajas con un agente de IA?** [Trabajar con Claude](docs/es/WORKING-WITH-CLAUDE.md)

## Los repositorios de Tenshi
| Repositorio | Qué es |
| --- | --- |
| [Tenshi-Backend](https://github.com/fabian7593/Tenshi-Backend) | Este repositorio: la API, los módulos, el generador y las skills |
| [Tenshi-Frontend](https://github.com/fabian7593/Tenshi-Frontend) | La app: Next.js, React y Tailwind, todas las pantallas, en cinco idiomas |
| [Tenshi-Website](https://github.com/fabian7593/Tenshi-Website) | El sitio web: los docs de los dos repositorios y el curso, en [fabian7593.github.io/Tenshi-Website](https://fabian7593.github.io/Tenshi-Website/es/) |

## Licencia
[Apache-2.0](LICENSE). Las contribuciones son bienvenidas: mira [CONTRIBUTING](CONTRIBUTING.md) (los commits se firman con el DCO, sin CLA) y el [Código de Conducta](CODE_OF_CONDUCT.md). Para reportar una vulnerabilidad, en privado por GitHub: [SECURITY](SECURITY.md).
