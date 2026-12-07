# 0025. Recibos como fotos con un número sin huecos, y la prueba con la tarjeta al inicio o al final

> English: [0025-receipts-as-snapshots-and-trial-card-modes.md](../../en/adr/0025-receipts-as-snapshots-and-trial-card-modes.md)

**Estado:** aceptada

## Contexto

Un SaaS que cobra necesita dos cosas que las primeras versiones de la facturación no tenían. Primero, un **recibo** por cada pago: un documento con un número, el vendedor, el comprador, lo que se compró y el total, que el cliente puede descargar y que el negocio puede mostrarle a un contador. Segundo, una elección sobre la **prueba gratis**: algunos productos piden la tarjeta cuando empieza la prueba (quienes se quedan pagan solos), otros la piden solo antes de que termine (más gente la prueba). Las dos preguntas parecen detalles, pero las dos tienen trampas: un recibo nunca debe cambiar después de emitido y su número no debe tener huecos ni repetidos aunque los pagos lleguen en el mismo instante, y una prueba que pide la tarjeta al inicio no debe cobrarle a la persona, no debe empezar hasta que la tarjeta esté de verdad guardada y no debe cobrar nada si la persona cancela.

## Decisión

- **Un recibo es una foto, escrita en la transacción del pago.** Cuando un pago pasa a `succeeded` el recibo se crea en la misma transacción que el cambio de estado, con una copia en JSON de todo lo que muestra (vendedor, comprador, líneas, descuento, totales, método, idioma). Cambiar después los datos de facturación, el plan o el precio nunca cambia un recibo. Un reembolso no es una edición: se agrega como nota cuando se lee el recibo. Un pago de monto `0` no tiene recibo.
- **El número sale de una fila contador que se bloquea primero.** `<PREFIJO><AÑO>-<6 dígitos>`, un contador por prefijo y año, tomado con sentencias que bloquean antes de que la transacción lea nada. Si la transacción se revierte el contador se revierte, así que **no hay huecos**; dos pagos en el mismo instante se esperan, así que **no hay repetidos**. La llave única de `payment_id` hace idempotente la emisión.
- **El PDF se hace al momento a partir de la foto** con `pdfkit` (en memoria, en el idioma de quien pagó, con la fuente estándar, así que una letra que no puede imprimir se muestra como `?` y las pruebas pueden leer el texto de vuelta). Nunca se guarda: la foto es la verdad, el archivo es una vista de ella.
- **Los datos de facturación pertenecen al dueño** (el usuario en modo single, la organización en modo multiempresa), se guardan con `PUT /me/billing_details` como actualización parcial y se auditan solo con los nombres de los campos.
- **El modo de la prueba es un ajuste que se copia en cada prueba.** `PLANS.TRIAL_PAYMENT_METHOD` es `"end"` (por defecto) o `"start"` y es en vivo, pero `billing_trials.card_mode` guarda el modo con que empezó una prueba, así que cambiar el ajuste nunca cambia una prueba en curso.
- **`"start"` es un pago de monto 0 y propósito `trial_setup`.** Pasa por la misma máquina de estados y los mismos webhooks que cualquier pago: el proveedor guarda un método de pago **sin cobrar**, y **solo cuando eso sale bien**, dentro de la transacción del pago, la facturación crea la prueba y la suscripción `trialing`. Los proveedores dicen si pueden hacerlo (`setupPaymentMethod`: fake, Stripe y PayPal sí; manual y Tilopay no. La [ADR 0026](0026-card-on-file-and-the-two-ways-to-renew.md) lo cambió: Tilopay sí con su tarjeta guardada, y PayPal solo con `RENEWAL: "automatic"`). Cancelar durante la prueba no cobra nada y le pide al proveedor que detenga sus propios cobros.
- **`"end"` empieza la prueba sin pago** y solo avisa que hace falta un método. Una prueba que termina sin uno pasa a `past_due`, no cobra nada y no pierde nada; los días de gracia y los reintentos hacen el resto.
- **Ambos modos conservan la regla de prueba del dueño** (`PLANS.TRIAL_PER_OWNER_ACCOUNT`), decidida por un índice único, y una Idempotency-Key repetida devuelve el mismo pago.

## Alternativas consideradas

- **Generar el recibo con datos vivos cada vez.** Es simple, pero un recibo cambiaría cuando el cliente edite sus datos de facturación o se renombre el plan, que es justo lo que un contador nunca debe ver.
- **Un número de `AUTO_INCREMENT` o de una secuencia.** Puede saltarse números (un insert revertido igual consume uno), y muchas reglas fiscales piden números sin huecos. El contador bloqueado cuesta una espera pequeña entre pagos del mismo prefijo y año, que no es nada junto al costo de un pago.
- **Guardar el archivo PDF.** Necesita almacenamiento, copias de seguridad y una forma de regenerarlo cuando mejora el diseño. Una vista hecha desde la foto es más barata y siempre tiene el último diseño.
- **Empezar la prueba primero y adjuntar la tarjeta después, en modo `"start"`.** Daría una prueba a gente cuya tarjeta fue rechazada. Hacer que la prueba dependa del método guardado cumple la promesa del modo: todos en una prueba tienen una tarjeta.
- **Dos caminos de código separados para los dos modos.** El doble de pruebas y el doble de errores. `trial_setup` reutiliza la máquina de pagos, así que la idempotencia, los webhooks y la conciliación ya funcionan para él.

## Consecuencias

- Todo pago que sale bien tiene un recibo, un evento auditado (`receipt.issued`) y, cuando `PAYMENTS.RECEIPTS.EMAIL` está activo, un correo con el PDF que puede fallar sin hacer fallar el pago.
- Los recibos de una persona van en la exportación de privacidad. Cuando se elimina la cuenta el recibo se queda (la contabilidad de un negocio normalmente debe guardarse) y, en modo single, se quita el comprador que lleva dentro; en modo multiempresa el comprador es la empresa y se queda.
- Un proyecto debe llenar `PAYMENTS.RECEIPTS.SELLER` antes de cobrar de verdad; Tenshi no puede conocer los datos legales del vendedor.
- La prueba con la tarjeta al inicio necesita un plan que el proveedor conozca (un id de precio para Stripe, un plan de facturación con un ciclo de prueba para PayPal) y un proveedor que pueda guardar un método. Solo el proveedor falso está probado de punta a punta por las pruebas: los reales necesitan una cuenta del proveedor.
- Detener los cobros de una prueba que se canceló es de mejor esfuerzo: depende de que el proveedor responda, un fallo se registra y la suscripción se termina otra vez en el proveedor cuando la prueba acaba. Stripe detiene los cobros al final de la prueba (`cancel_at_period_end`, así que reanudar lo deshace); PayPal no tiene esa opción, así que su suscripción se cancela de inmediato y una prueba reanudada pide un medio de pago al terminar. Comprueba en el proveedor que una prueba cancelada no deje ninguna suscripción.
- `pdfkit` está fijado a la línea 0.17: desde la 0.21 necesita un módulo ES que el ejecutor de pruebas del framework todavía no puede cargar.
- Migraciones nuevas: `TrialCardMode` (`billing_trials.card_mode`), `BillingDetails` y `Receipts` (`receipts` y `receipt_counters`).

## Guías y pruebas relacionadas

- [Facturación](../modules/billing.md#32-lo-que-la-fase-21k-agregó-a-la-facturación) (los dos modos de prueba, "¿Cuál elijo?", la cotización de un cupón, los datos de facturación) y [Pagos](../modules/payments.md#32-recibos-y-la-configuración-de-la-prueba-21k) (recibos, la configuración de la prueba).
- [ADR 0004](0004-unknown-payment-state.md) y [ADR 0005](0005-mandatory-idempotency-key.md): la máquina de pagos que reutiliza `trial_setup`.
- `test/e2e/Receipts.e2e.test.ts`, `test/unit/ReceiptPdf.test.ts`, `test/e2e/TrialCardMode.e2e.test.ts`.
