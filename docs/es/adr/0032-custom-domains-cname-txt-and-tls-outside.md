# 0032. Dominios propios: subdominio con CNAME, TXT como prueba de dueño, y TLS a pedido fuera de la aplicación

> English: [0032-custom-domains-cname-txt-and-tls-outside.md](../../en/adr/0032-custom-domains-cname-txt-and-tls-outside.md)

**Estado:** aceptada

## Contexto

La marca blanca de una empresa ([ADR 0029](0029-company-branding-slug-and-contrast.md)) escondía la marca del SaaS pero no su dirección: el ingreso de una empresa era `/o/{slug}` en el dominio del SaaS, y los enlaces de sus invitaciones también. Una agencia que revende el producto necesita toda la aplicación en `app.agencia.com`.

Había que responder tres preguntas: qué nombres puede usar una empresa, cómo saber que un nombre es suyo (escribir `app.google.com` en un formulario no prueba nada), y quién emite el certificado HTTPS de un nombre que ayer nadie conocía.

## Decisión

- **Solo un subdominio, con un CNAME** a un nombre del SaaS (`TENANCY.CUSTOM_DOMAIN_TARGET`). El cliente nunca escribe una IP, así que el SaaS puede mudar sus servidores sin pedirle a nadie que cambie nada. Se rechazan los nombres del propio SaaS, las direcciones IP y los nombres reservados.
- **Un registro TXT demuestra de quién es.** `_tenshi-verify.<dominio>` con un token de la empresa. El CNAME solo informa: un cliente cuyo DNS usa un proxy lo esconde, y el dominio es suyo igual. El token es de la empresa y no cambia.
- **Gana quien controla el DNS.** Un dominio es único. El que lo demostró se lo queda (`409 domain_taken`); una empresa que solo lo escribió no bloquea al dueño, que recibe su propio registro en el `409` y toma el dominio al crearlo. Sin ticket de soporte y sin dominios apartados por un extraño.
- **La prueba se revisa cada día.** Tres días seguidos sin el registro apagan el dominio, porque uno que venció puede ser ya de otra persona. Un DNS que no contesta nunca cuenta. Si el registro vuelve, se enciende solo, y a la gente de la empresa se le avisan las dos cosas.
- **El HTTPS no es de la aplicación.** El proxy que está delante emite los certificados (Caddy a pedido, Cloudflare for SaaS, Vercel) y primero pregunta `GET /public/tls/allowed`. Tenshi no guarda ninguna llave privada ni habla con ninguna autoridad de certificados.
- **No se borra nada.** Un interruptor apagado o un plan más bajo (`custom_domain`) deja de aplicar el dominio y lo conserva.
- **Las respuestas públicas no dicen nada.** El mismo `404` para un dominio que no existe, que espera, que falló, o cuya empresa está cerrada, en pausa o en otro plan.
- **Quién puede entrar en un host lo responde el backend, ya filtrado** (`GET /me/organizations/by-domain`). Un espacio de cliente abre en el dominio de su agencia, y su gente nunca debe saber que hay una agencia ([ADR 0030](0030-agency-access-is-resolved-not-copied.md)): darle al front end el id de la agencia para que compare se lo diría.

Es el estándar de la industria: Vercel, Shopify, Cloudflare for SaaS y HighLevel piden un CNAME y un TXT o una prueba equivalente.

## Alternativas consideradas

- **El dominio principal (`agency.com`) con un registro A.** El DNS no permite un CNAME ahí, así que el cliente escribiría la IP del SaaS y cada cambio de servidor rompería a todos los clientes. Además muchos tienen ahí su página web.
- **Solo el CNAME como prueba** (si apunta aquí, es suyo). Más sencillo, pero falla detrás de un proxy, y un CNAME viejo que el cliente olvidó deja que otra cuenta tome el nombre (un «subdomain takeover»).
- **Comprobar con un archivo o un correo.** Un archivo necesita que el dominio apunte aquí antes de estar demostrado; un correo a `admin@agency.com` no le llega a nadie en la mayoría de las empresas.
- **Emitir los certificados dentro de Tenshi (ACME).** Llaves privadas en la base de datos, las renovaciones, los límites de la autoridad y los puertos 80 y 443 en la aplicación: el trabajo que Caddy ya hace bien, con mucho más riesgo.
- **Un certificado comodín del SaaS.** Cubre `*.misaas.com`, nunca el dominio de un cliente.

## Consecuencias

- Columnas nuevas en `organizations` (`custom_domain` y cinco más; migración `OrganizationCustomDomain`, nada de lo que existe cambia) y el job `tenshi:custom-domains`.
- La aplicación necesita un proxy que emita certificados a pedido o una integración con uno que tenga API. [Despliegue](../DEPLOYMENT.md#dominios-propios-de-tus-clientes) trae el archivo de Caddy.
- La sesión y el ingreso con un proveedor externo siguen en el dominio principal. Un pago vuelve al dominio donde se hizo si ese dominio abre la empresa de la petición (`return_host`, 2.1r.2); cualquier otro vuelve al dominio principal, así que nunca es una redirección abierta. La dirección del remitente de los correos también: enviar desde el dominio del cliente necesita SPF y DKIM de cada uno, y es otra decisión.
- La lista de terminaciones de dos partes (`co.uk`, `com.br`...) es corta y se mantiene a mano, sin dependencia: una terminación rara que falte deja pasar un dominio principal como si fuera un subdominio, y entonces su CNAME no funciona. No daña a nadie más.
