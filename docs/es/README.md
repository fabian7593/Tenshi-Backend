# Índice de la documentación

> English: [docs/en/README.md](../en/README.md) · [README del proyecto](../../README.es.md) · [Sitio web, con buscador](https://fabian7593.github.io/Tenshi-Website/es/)

Todas las guías tienen la misma forma: qué es, un ejemplo pequeño y real, cómo funciona, por qué se construyó así, qué protege, las pruebas que debes estudiar, preguntas de entrevista y un ejercicio.

## Empieza aquí
| Documento | Qué encuentras |
|---|---|
| [Arma tu SaaS y véndelo](BUILD-AND-SELL.md) | Qué opciones elegir para tu caso, cuatro ejemplos completos con sus planes y precios, el super admin, la IA sin perder dinero y la lista para salir a producción |
| [Qué puedes construir con Tenshi](WHAT-YOU-CAN-BUILD.md) | Para todos, sin palabras técnicas: quién es quién, qué puedes vender, cómo cobras, qué no trae |
| [Primeros pasos](GETTING-STARTED.md) | Instalar, `npm run tenshi init`, las primeras peticiones, tu primera función a partir de un spec |
| [Elegir la base de datos](DATABASES.md) | MariaDB, MySQL, PostgreSQL o SQL Server: cuál elegir, un ejemplo de cada uno, qué cambia |
| [Modelos de SaaS](SAAS-MODELS.md) | Por persona, equipo, agencia o una lista de marcas: un producto real de cada uno, sus interruptores, cómo cobrar, qué se puede y qué no |
| [Quién decide qué](WHO-DECIDES-WHAT.md) | Los cuatro niveles que encienden las cosas (el proyecto, el super admin, una empresa, una persona) y el inventario de cada interruptor |
| [Elige la forma de tu producto](PRODUCT-SHAPES.md) | Un SaaS normal o un SaaS con empresas: cómo elegir al empezar, cómo cambiar después, qué muestra la web |
| [Ruta de aprendizaje](LEARNING-PATH.md) | Los diez pasos desde lo básico hasta lo avanzado, con las pruebas que debes estudiar |
| [Glosario](GLOSSARY.md) | Cada término en una línea |
| [Las skills](SKILLS.md) | Configura el modelo, los planes, los pagos y los idiomas respondiendo preguntas: qué skill para qué, y los comandos que hay detrás |
| [Trabajar con Claude](WORKING-WITH-CLAUDE.md) | Construye con un agente de IA: skills, reglas y una conversación de ejemplo |

## El núcleo
| Documento | Qué encuentras |
|---|---|
| [Arquitectura](ARCHITECTURE.md) | `tenshi/` y `src/`, las capas, el arranque, la API pública |
| [Capas y una petición](core/request-lifecycle.md) | Una petición desde la ruta hasta la base de datos y de vuelta |
| [Módulos y el generador](core/modules-and-generator.md) | `defineModule`, instalar frente a activar, el generador |
| [Transacciones y concurrencia](core/transactions-and-concurrency.md) | Cambios atómicos, savepoints, deadlocks |
| [Patrones](PATTERNS.md) | Los patrones de diseño que se usan, con los archivos reales |
| [SOLID](SOLID.md) | Cada principio con un ejemplo de Tenshi |
| [Convenciones](CONVENTIONS.md) | Nombres, errores, encabezados, pruebas, lint |
| [Decisiones (ADR)](adr/README.md) | Por qué se tomó cada decisión grande |

## Módulos
| Guía | Qué encuentras |
|---|---|
| [Autenticación](modules/auth.md) | Registro, inicio de sesión, sesiones, OAuth |
| [2FA](modules/two-factor.md) | TOTP y códigos de recuperación |
| [Roles y permisos](modules/roles-and-permissions.md) | Niveles, alcances, anti-escalada de privilegios |
| [Multi-tenant](modules/multi-tenant.md) | Organizaciones, aislamiento, cambio de organización |
| [Facturación](modules/billing.md) | Planes, suscripciones, cupones, prorrateo |
| [Pagos](modules/payments.md) | Proveedores, idempotencia, conciliación |
| [Créditos de IA](modules/credits.md) | Billetera, ledger, reservas, 402 |
| [Caché](modules/cache.md) | Memoria y Redis, etiquetas, ETag |
| [Cola y trabajos](modules/queue-and-jobs.md) | Trabajos («jobs») durables, reintentos, cron |
| [Webhooks](modules/webhooks.md) | Eventos firmados hacia otros sistemas |
| [Subidas de archivos](modules/uploads.md) | tus, Range, CSV, extracción de texto |
| [OpenAPI y el generador](modules/openapi-and-generator.md) | El contrato de la API y el cliente |
| [Auditoría y logs](modules/audit-and-logs.md) | Quién hizo qué |
| [Privacidad](modules/privacy.md) | Exportar y borrar datos |
| [Notificaciones y correo](modules/notifications-and-email.md) | Proveedores, plantillas, anuncios y el boletín |
| [Idiomas (i18n)](modules/i18n.md) | Los cinco idiomas, cómo recibe cada persona el suyo, fuentes, agregar uno |
| [Plataforma](modules/platform.md) | Ajustes, «feature flags», UDC, health |

## IA
| Guía | Qué encuentras |
|---|---|
| [IA y agentes](modules/ai-and-agents.md) | Proveedores, chat, ejecuciones reanudables |
| [Embeddings, RAG y coincidencia semántica](modules/embeddings-and-rag.md) | Vectores y búsqueda híbrida |
| [Guardrails](modules/guardrails.md) | OWASP LLM Top 10 |
| [MCP](modules/mcp.md) | Servidor, cliente, aprobaciones, tokens |
| [Prompts y evals](modules/prompts-and-evals.md) | Versiones, A/B, medir la calidad |
| [Reportes](modules/reports.md) | Los datos preguntados a mano, en palabras o en el chat |
| [Programados](modules/schedules.md) | Tareas y reportes que corren solos |
| [Chat para clientes](modules/customer-chat.md) | Un chat en el sitio web de cada empresa, para sus propios clientes |
| [Contactos de la página de inicio](modules/leads.md) | Quién pidió una demostración o se unió a la lista de espera |

## Operación
| Documento | Qué encuentras |
|---|---|
| [Configuración](CONFIGURATION.md) | Cada clave de `tenshi-config.json` y cada variable de entorno |
| [Despliegue](DEPLOYMENT.md) | Compilación, Docker, pm2 o clúster nativo |
| [Seguridad](SECURITY.md) | Diez ataques y sus respuestas, los límites, varios servidores, la auditoría y lo que te toca a ti |
| [Pruebas](TESTING.md) | Unitarias, de integración, e2e, pruebas opt-in, cobertura |
| [Actualización](UPGRADING.md) | Cómo pasar a una versión nueva, hasta la 2.3 |
| [Glosario de traducción](i18n-glossary.md) | Las palabras del producto en los cinco idiomas |

## Contribuir
[CONTRIBUTING](../../CONTRIBUTING.md) · [SECURITY](../../SECURITY.md) · [CHANGELOG](../../CHANGELOG.md) · [CLAUDE.md](../../CLAUDE.md) · [AGENTS.md](../../AGENTS.md)
