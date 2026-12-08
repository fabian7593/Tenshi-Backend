# 0029. Marca de la empresa: el plan decide el nivel, el slug es estable y se retiene al abandonarlo, y el color debe pasar una prueba de contraste

> English: [0029-company-branding-slug-and-contrast.md](../../en/adr/0029-company-branding-slug-and-contrast.md)

**Estado:** aceptada

## Contexto

`TENANCY.ORG_BRANDING` existía desde 2.1j pero nada lo leía. Un SaaS que vende a empresas necesita tres cosas: que una empresa muestre su logo y su color (basic), que una agencia pueda ocultar la marca del SaaS y tener su propia dirección (white label), y que ninguna de las dos rompa la app ni abra un hueco. Las preguntas sin respuesta obvia: quién decide lo que una empresa puede usar (el interruptor o el plan), cómo se guarda la dirección de una empresa para que un enlace viejo nunca abra la página de otra, qué vuelve aceptable a un color y cómo se guarda un logo sin creerle al navegador.

## Decisión

- **El interruptor y el plan deciden juntos.** El interruptor (`off`, `basic`, `white_label`) dice lo que ofrece el despliegue; las características de plan `branding` y `white_label` dicen lo que compró cada empresa. El nivel es el menor de los dos: `white_label` con un plan que solo tiene `branding` es `basic`. Sin el módulo de facturación decide solo el interruptor. **Lo que una empresa guardó nunca se borra** cuando baja de plan: deja de aplicarse y vuelve con el plan, así una bajada es reversible y nadie pierde un logo por un pago tardío.
- **Las capacidades dicen el modo, no el plan.** `GET /app/capabilities` es pública y está en caché, así que no puede conocer a una empresa. El nivel y las características de la empresa están en `GET /organization/branding`, y lo que se aplica está en `GET /me/context` (`branding`).
- **El slug es único, estable y generado.** Sale del nombre (más los primeros caracteres del id cuando el nombre está en uso, es corto o reservado) al crear la empresa (y de la migración para las que ya existen, las más antiguas primero), así que renombrar nunca lo cambia y dos empresas nunca chocan. De 3 a 40 caracteres, `a-z0-9` y guiones simples, que no sea una palabra reservada. Un índice único decide una carrera.
- **Un slug abandonado se retiene 90 días para otras empresas.** El slug viejo pasa a `organization_retired_slugs`. Otra empresa que lo pida recibe `409 slug_retired` con la fecha en que queda libre; la misma empresa puede recuperarlo. Por qué: si la empresa A abandona `acme` y la empresa B lo toma al minuto siguiente, todo enlace, marcador y correo viejo de A abre la página de B (una puerta de phishing). 90 días bastan para que los enlaces viejos mueran y no son tantos como para perder un nombre para siempre. Una empresa cerrada conserva su slug para siempre.
- **La lectura pública es chica y uniforme a propósito.** `GET /organization/branding/public?slug=` pide la API key pero no token, responde solo lo que un extraño puede ver (`display_name`, `logo_url`, `accent_color`, `hide_powered_by`) y responde el **mismo `404`** para un slug que no existe, una empresa cerrada, una empresa cuyo plan no da `white_label` y un slug mal escrito, así que no sirve para averiguar qué empresas existen ni qué pagan.
- **El color de acento debe poder leerse.** El color se revisa con la luminancia relativa de WCAG 2.x: al menos **3:1** contra el fondo claro `#ffffff` y el oscuro `#17131f` (el nivel AA para elementos que no son texto: botones, anillos de foco, íconos), y el texto encima, negro o blanco (el de mayor contraste), al menos **4.5:1**. Un fallo es `400 low_contrast` con la razón por tema. Por qué no dejarlo a la empresa: un acento blanco sobre una página blanca vuelve invisibles los botones, y el ticket de soporte le llega al SaaS, no a la empresa.
- **El logo se copia y se lee por sus bytes.** La persona lo sube con el módulo de subidas; Tenshi comprueba que sea suyo, que esté terminado y que sea un PNG, JPEG o WebP real **leyendo el archivo** (nunca creyendo el tipo de contenido), de máximo 512 KB y de 64 a 2048 píxeles por lado, y lo **copia** a `organization-logos/<al-azar>.<ext>`. Por qué una copia: el logo no debe desaparecer cuando se borra la subida, y la dirección pública no lleva el id de la empresa. Por qué no SVG: puede llevar scripts.
- **Ningún permiso nuevo.** `organization.update` ya significa «puede cambiar la empresa». Un segundo permiso sería una cosa más que explicar para una función que son unos campos de la misma pantalla.
- **El nombre del remitente, no la dirección.** Con el nivel `white_label` el correo de invitación llega de «Nombre de la empresa»; la dirección sigue siendo la de la app, porque enviar como otro dominio falla en SPF y DKIM.

## Alternativas consideradas

- **Solo el interruptor, sin características de plan.** Más simple, pero entonces el white label no se puede vender como función premium, que es como suele armarse el negocio.
- **Borrar la marca cuando el plan baja.** Datos más limpios, pero castiga un pago tardío con una pérdida que no se deshace.
- **Capacidades por empresa.** Son públicas y están en caché; hacerlas depender de quien llama rompe las dos cosas.
- **Dejar que la empresa elija cualquier slug de inmediato, para siempre.** Acaparamiento y toma de enlaces viejos. Un bloqueo permanente perdería buenos nombres para siempre; 90 días es el punto medio.
- **Un mínimo fijo de luminosidad del color en vez de una razón de contraste.** Es incorrecto para algunos tonos; la razón es el estándar que usan las auditorías de accesibilidad.
- **Atar el logo a la subida.** El logo se rompería el día que la persona borra la subida o sale de la empresa.
- **Un dominio propio para la empresa.** Necesita DNS, certificados y cookies por dominio; es una fase posterior. El slug es el primer paso y no cierra esa puerta.

## Consecuencias

- Un proyecto con `white_label` debe darle la característica `white_label` a un plan, o ninguna empresa la tiene.
- Un color muy claro o muy oscuro se rechaza; el acento que sirve en los dos temas es un tono medio (el celeste `#38bdf8` del tema oscuro por defecto falla sobre blanco).
- Cuando se reemplaza o se quita un logo, su archivo viejo se borra después del commit (si falla, se registra un log ERROR con la clave y la petición igual sale bien).
- Las palabras reservadas y los 90 días son constantes del código; cambiarlos es un cambio de código, no una configuración.
- El slug es público: lo elige la empresa y no debe contener nada privado.
- Las empresas que existían antes reciben un slug de la migración; un nombre sin letras usables recibe `org-` más una parte del id.
