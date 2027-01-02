# Qué puedes construir con Tenshi

> English: [original](../en/WHAT-YOU-CAN-BUILD.md)
> **Nivel:** para todos, no hace falta programar  ·  **Tiempo de lectura:** 20 min

Esta guía es para quien decide el negocio: qué se puede vender, a quién, cómo se cobra y qué ve el cliente. Las palabras son sencillas a propósito. Si además quieres los interruptores y el código, lee [Modelos de SaaS](SAAS-MODELS.md).

**SaaS** es un programa que la gente usa por internet y paga mientras lo usa, como Slack o Canva. Nadie instala nada.

## Tenshi en tres frases

1. Tenshi es una base ya hecha para construir tu propio SaaS: el registro, las empresas, los equipos, los roles, los planes, los cobros, los idiomas y la seguridad ya están resueltos.
2. Tú pones la idea, y quien lo construye solo hace **lo que hace distinto a tu producto**: las citas, las publicaciones, las facturas.
3. Es gratis y de código abierto: pagas tu servidor, tu servicio de correo y lo que tu empresa de pagos se lleva de cada cobro. Tenshi no se lleva nada. Su licencia (Apache-2.0) te deja vender lo que construyes y mantener privado tu propio código; lo que cuenta es la [licencia](../../LICENSE).

## Contenido

- [1. Quién es quién](#1-quién-es-quién)
- [2. Qué tipos de producto puedes construir](#2-qué-tipos-de-producto-puedes-construir)
- [3. Cómo cobras](#3-cómo-cobras)
- [4. Tu marca y la marca de tu cliente](#4-tu-marca-y-la-marca-de-tu-cliente)
- [5. Idiomas](#5-idiomas)
- [6. Seguridad y privacidad](#6-seguridad-y-privacidad)
- [7. Lo que ves tú como dueño](#7-lo-que-ves-tú-como-dueño)
- [8. Lo que no trae, y por qué](#8-lo-que-no-trae-y-por-qué)
- [9. Las preguntas que te harán tus clientes](#9-las-preguntas-que-te-harán-tus-clientes)
- [10. Qué necesitas para empezar](#10-qué-necesitas-para-empezar)

## 1. Quién es quién

Esta es la parte más importante. Casi todas las dudas («¿quién paga?», «¿qué ve esta persona?») se contestan aquí.

| Quién | Qué es | Qué hace | ¿Paga? |
|---|---|---|---|
| **Tú** (el *super admin*) | El dueño del SaaS | Creas los planes, ves todas las empresas y todos los pagos, ayudas a los clientes | No. **Cobras** |
| **El dueño de una empresa** | Una persona que se registra en tu SaaS para obtener lo que ofrece. Es tu cliente | Crea su empresa, elige el plan y, si tu SaaS tiene equipos, invita a su equipo | **Sí.** Te paga a ti |
| **El equipo** | El equipo de esa persona, cada uno con un rol | Trabajan en la empresa, cada uno con sus permisos | No |
| **La agencia** | Solo en un SaaS donde una cuenta maneja varios negocios | Le da a cada negocio que maneja un espacio propio. Esos negocios no ven la agencia ni se ven entre ellos | **Sí**, un plan por todos los negocios que maneja |

**No todos los SaaS tienen equipo.** En un SaaS para una persona, como Midjourney, quien se registra trabaja solo: solo estás tú y tus clientes. Y solo hay agencia si tu SaaS es para agencias (la sección 2 explica cada tipo).

Tres ideas para recordar:

- **Entran personas, nunca empresas.** Una persona entra con su correo. Si tiene más de una empresa, elige a cuál entrar. Una cuenta, varias empresas.
- **El plan es de la empresa.** Si una persona del equipo se va, el plan y el trabajo se quedan en la empresa.
- **Cada empresa es un cuarto cerrado.** Lo que está en una empresa nunca se ve en otra, aunque las dos sean de la misma persona.

### Cómo nace una empresa

1. **Una persona se registra** con su nombre, su correo y su contraseña. Esa es su cuenta, todavía no la empresa.
2. Tenshi le pide **el nombre de su empresa**, y esa persona queda como dueña. (A quien fue invitado no se le pide: entra a la empresa que lo invitó.)
3. **La empresa elige un plan y lo paga.** La tarjeta la escribe el dueño, o alguien del equipo con ese permiso.
4. **El dueño invita al equipo.** El equipo no paga nada.

**¿Tu SaaS es para una sola persona?** Entonces no hay paso 2: la persona tiene el plan y lo paga.

**¿El dueño se va?** Primero le traspasa la empresa a otra persona del equipo (Miembros › Traspasar la empresa). El plan y los datos se quedan. **La tarjeta de quien se va se quita y no se vuelve a cobrar.** El plan sigue hasta el día que ya está pagado, y desde ahí lo paga el dueño nuevo: un aviso le dice hasta cuándo y qué hacer.

### Quién le paga a quién

Dos ejemplos, cada uno con un solo tipo de SaaS:

| Tu SaaS | Quién se registra | Lo que recibes cada mes | Quién no paga nada |
|---|---|---|---|
| **Para empresas con equipo**, como Slack | 3 empresas eligen el plan Pro, de 7.00 | `3 × 7.00 = 21.00` | Sus equipos: la empresa paga por ellos |
| **Para agencias**, como GoHighLevel | 1 agencia elige el plan Agencia, de 29.00, que cubre 3 negocios | `29.00` | Los 3 negocios, a ti: le pagan a la agencia, fuera de tu SaaS |

### «2 de 3»: cómo se lee

- **«3 de 10 personas»**: en la empresa hay 3 personas, y el plan permite 10.
- **«2 de 3 espacios de cliente»**: la agencia tiene 2 clientes, y el plan permite 3.

La palabra **asiento** es el lugar de una persona. Si compras 5 asientos, entran 5 personas. Alguien invitado que todavía no ha entrado también ocupa un lugar.

## 2. Qué tipos de producto puedes construir

Hay cinco tipos. Los productos reales son ejemplos de cada tipo, para que vayas a mirarlos; no son clientes de Tenshi.

| Tipo | Productos reales que funcionan así | Una idea con Tenshi |
|---|---|---|
| **Para una persona** | Midjourney, el plan individual de Grammarly | Una aplicación para estudiar con inteligencia artificial: cada estudiante paga 7.00 al mes y tiene sus propios apuntes |
| **Para empresas con equipo** | Slack, Notion, GitHub | Las citas de una clínica: paga la clínica; entran la recepción y los doctores, y cada quien ve lo que le toca |
| **Para una persona o para un equipo** | Canva, Notion | Facturas para profesionales independientes: el plan Solo es para una persona, y el plan Equipo para cinco. Pasar de uno a otro es un clic |
| **Para agencias con clientes** | GoHighLevel | Redes sociales para agencias: la agencia lleva 10 marcas, y el dueño de cada marca entra a aprobar las publicaciones |
| **Para una empresa con muchas tiendas o marcas** | Hootsuite, Mailchimp | Control de inventario: una empresa, cinco tiendas y un solo plan. Las tiendas son una lista: nadie entra «como tienda» |

### Cuál elijo

Contesta en orden y quédate en el primer «sí»:

1. ¿Tus clientes tendrán **clientes propios que también entran**? La agencia.
2. ¿**Varias personas** del mismo cliente trabajarán juntas? Empresas con equipo.
3. ¿Una empresa llevará **muchas marcas o tiendas**, pero nadie de ellas entra? Una empresa con una lista de marcas.
4. ¿Ninguna? Para una persona. Es el más simple, y puedes pasar a empresas después sin perder nada.

### Un ejemplo completo: redes sociales para agencias

Quieres vender una plataforma para publicar en redes sociales, y tus clientes son agencias.

- **La agencia** se registra. Es tu cliente y paga un plan.
- **Cada marca** que lleva es un espacio de cliente: sus publicaciones y sus fotos van aparte.
- **El community manager** es una persona de la agencia. Entra solo a las marcas que tiene asignadas.
- **El dueño de la marca** recibe una invitación, entra y aprueba las publicaciones. Ve solo su marca, con el logo de la agencia.

Lo puedes cobrar de dos formas:

| | Por cantidad de marcas | Por persona |
|---|---|---|
| Cómo es | Inicio: 3 marcas por 29.00. Estudio: 10 marcas por 79.00 | 15.00 por cada persona de la agencia |
| Una agencia con 8 marcas y 4 personas paga | 79.00 | `4 × 15.00 = 60.00` |
| Es buena porque | El precio sube cuando sube tu costo | Es fácil de entender |

Si no sabes, elige **por cantidad de marcas**. Y si el dueño de la marca nunca va a entrar, hay algo más simple: una agencia con una lista de marcas, y un plan que dice cuántas puede tener.

## 3. Cómo cobras

Los planes y los precios los cambias cuando quieras, desde una pantalla. Quien ya pagaba conserva su precio.

### Los planes

Un plan es un nombre, un precio y lo que incluye. Estos son los que vienen de ejemplo, y tú los cambias:

| | Gratis | Pro | Agencia |
|---|---|---|---|
| Al mes | 0 | 7.00 | 29.00 |
| Personas | 2 | 10 | 10 |
| Clientes de la agencia | | | 3 |
| El logo y el color del cliente | No | Sí | Sí |
| Sin tu nombre | No | No | Sí |

Puedes cobrar por día, semana, mes o año, varios meses pagados de una vez, o un solo pago para siempre.

*Un ejemplo de un mes.* Tienes 100 empresas en Gratis, 40 en Pro y 5 en Agencia. Recibes `40 × 7.00 + 5 × 29.00 = 280.00 + 145.00 = 425.00`.

### Por persona

En vez de un precio fijo, cada persona cuesta algo. Así cobran Slack, Notion y GitHub.

*Un ejemplo, a 7.00 por persona.*

| Día | Qué pasa | Qué se cobra |
|---|---|---|
| El 1 | La empresa empieza con 3 personas | `3 × 7.00 = 21.00` |
| El 16 | Entran dos personas más, cuando falta medio mes | Solo la mitad que falta: `2 × 3.50 = 7.00` |
| El 1 del mes siguiente | Ya son 5 | `5 × 7.00 = 35.00` |

**¿Cuál elijo, un plan fijo o por persona?** Un plan fijo, si tus clientes son pequeños y quieren saber cuánto van a pagar. Por persona, si cada persona nueva le saca provecho de verdad a tu producto.

### La prueba gratis

El cliente prueba el plan de pago, completo, durante los días que tú decidas: 14, por ejemplo. Antes de que termine recibe un aviso.

- **Sin tarjeta** (como viene): más gente la prueba. Cuando termina, si no paga, no pierde nada: pasa al plan gratis.
- **Con tarjeta desde el inicio**: la prueba menos gente, pero se queda una parte mayor. No se cobra nada hasta que termina la prueba.

**¿Cuál elijo?** Sin tarjeta mientras tu producto es nuevo. Con tarjeta si cada prueba te cuesta dinero.

Cada cliente tiene una sola prueba: abrir una segunda empresa no da otra.

### Los créditos

Los créditos son como el saldo de un teléfono prepago: cada acción gasta un poco. Sirven cuando una acción **te cuesta dinero**, como las imágenes o los textos hechos con inteligencia artificial.

*Un ejemplo.* Una imagen cuesta 5 créditos. El plan da 300 al mes: 60 imágenes. Quien necesita más compra un paquete de 500 créditos: 100 imágenes más. Si una imagen falla, los créditos se devuelven.

Si al cliente no le alcanza, la aplicación lo dice y no hace nada: «Cuesta 5 créditos y tienes 3». Y como paga **antes** de usar, nunca pierdes dinero por una tarjeta que falla.

### Regalarlo, o dar un descuento

- **Un plan de cortesía**: le das un plan completo a alguien, por unos meses o para siempre. Para un socio, un periodista o un cliente al que le debes una disculpa. Nunca se cobra, y no se mezcla con tus ingresos.
- **Un cupón**: una palabra que el cliente escribe y que le quita algo al precio. «Mitad de precio el primer mes»: Pro pasa de 7.00 a 3.50, y al mes siguiente vuelve a 7.00. Tú decides cuántas veces se puede usar y hasta cuándo.

### Cómo te llega el dinero

Con tarjeta (con Stripe, PayPal o Tilopay), o por transferencia bancaria o SINPE Móvil: ahí el cliente manda la foto del comprobante y alguien de tu equipo lo aprueba. Cada pago da un recibo numerado. Puedes devolver un pago, todo o una parte.

### Si estás empezando

No enciendas todo. **Un plan gratis y un plan de pago por mes** alcanzan. Lo demás (por persona, créditos, anual, agencias) ya está ahí para el día que tus clientes lo pidan.

## 4. Tu marca y la marca de tu cliente

Tu cliente puede querer que su gente vea **su** logo y no el tuyo. Hay cuatro niveles, y tú decides qué plan incluye cada uno:

| Nivel | Qué ve su gente | La dirección que escribe | ¿Sale tu nombre? |
|---|---|---|---|
| **Nada** (como viene) | Tu logo y tus colores | La tuya: `app.tusaas.com` | Sí |
| **Marca** | El logo, el color y el nombre del cliente, dentro de la aplicación | La tuya | Sí, pequeño |
| **Marca blanca** | Lo mismo, y su propia página para entrar, con su logo | La tuya, con su nombre adentro: `app.tusaas.com/o/suempresa/sign-in` | No, si lo oculta |
| **Dominio propio** | Lo mismo, en toda la aplicación | **La suya**: `app.suempresa.com` | No, si lo oculta |

Productos reales que lo hacen: Slack muestra el ícono de cada empresa, Shopify usa el dominio de cada tienda, y GoHighLevel les da marca blanca a las agencias.

**¿Cómo pone el cliente su propio dominio?** Lo escribe, copia dos líneas en el sitio donde compró el dominio y pulsa «Verificar». Nada más, y se hace una sola vez.

**Lo que no cambia.** Los recibos de pago y los correos de seguridad siempre llevan **tu** nombre, porque tú eres quien cobra y quien protege la cuenta. Y los correos salen de tu dirección, aunque las invitaciones lleven el nombre del cliente.

> **Para quien instala el servidor:** los dominios propios necesitan una preparación, una sola vez, para que cada dirección abra con el candado del navegador (HTTPS). Un programa gratuito lo hace solo desde entonces. Los pasos están en [Despliegue](DEPLOYMENT.md#dominios-propios-de-tus-clientes).

## 5. Idiomas

Tenshi habla cinco idiomas: **inglés, español, portugués (Brasil), chino y japonés**. Tú eliges cuáles usa tu SaaS.

- **Cada persona lee en el suyo.** Se toma de su navegador cuando se registra, y lo puede cambiar. En la misma empresa, el dueño puede leer en español y una persona del equipo en inglés.
- **No son solo las pantallas**: también los correos, los avisos y los recibos.
- **Tú escribes tus nombres en cada idioma.** Tu plan puede llamarse «Familia» en español y «Family» en inglés. Si no escribes uno, se muestra el original.
- **Puedes reescribir los avisos.** Si «Tu pago falló» te suena frío, escribe tu propio texto, en cada idioma. Y si te arrepientes, vuelves al original.

Antes de vender en un idioma nuevo, pídele a alguien que lo hable de nacimiento que lea la aplicación.

## 6. Seguridad y privacidad

| Qué | En palabras simples |
|---|---|
| **Entrar con dos pasos** | Además de la contraseña, un código del teléfono. Cada persona lo enciende, y tú puedes hacerlo obligatorio para algunos roles |
| **Contraseñas** | Después de 3 errores, la cuenta se bloquea 15 minutos. No se aceptan contraseñas fáciles |
| **Dónde tengo la sesión abierta** | Cada persona ve sus sesiones abiertas y las puede cerrar |
| **Permisos** | Cada persona hace solo lo que su rol permite |
| **Empresas separadas** | Una empresa nunca ve los datos de otra |
| **El registro** | Qué se hizo, quién lo hizo y cuándo. Se guarda un año, y lo de seguridad, dos |
| **Ayudar a un cliente** | Puedes entrar a una empresa a mirar, con un motivo. Solo puedes mirar, salvo que lo configures distinto, y la empresa ve quién entró y por qué |
| **Mis datos** | Cada persona puede descargar lo que la aplicación guarda de ella |
| **Borrar mi cuenta** | Cada persona lo hace sola. Quien es el único dueño de una empresa, antes la entrega o la cierra |
| **Tarjetas** | El número de la tarjeta va directo a la empresa de pagos. Nunca pasa por tu servidor |

Esto te ayuda a cumplir las leyes de protección de datos, pero no reemplaza a tu abogado: los términos y la política de privacidad de tu negocio son tuyos.

## 7. Lo que ves tú como dueño

- **Los números**: cuánto entra cada mes, cuántos clientes tienes, cuántos probaron y se quedaron, cuántos se fueron y por qué.
- **Las empresas**: todas, con su dueño, su plan y su gente. Puedes suspender una: mientras tanto no se le cobra, y los días que tenía pagados se le devuelven cuando regresa.
- **Los planes, los cupones, los créditos y los pagos**: se crean y se cambian desde pantallas.
- **Las personas**: todas las cuentas, y qué puede hacer cada rol.
- **Las novedades por correo**: les escribes a todos, o a algunos. Con el boletín encendido, le llegan solo a quien dijo que sí, y cada correo trae un botón para dejar de recibirlas.

## 8. Lo que no trae, y por qué

Es mejor saberlo ahora que después de prometerlo.

| Qué | Por qué no | Qué puedes hacer |
|---|---|---|
| **Cobrar al final del mes por lo que se usó**, como la electricidad | El cliente usa primero y paga después: si la tarjeta falla, pierdes tú | Créditos: paga primero. Así les cobra OpenAI a las empresas que usan su inteligencia artificial |
| **Un mercado**, donde otros venden y tú les pagas | Repartir dinero de otras personas tiene sus propias leyes e impuestos | Usar un servicio especial para eso |
| **Una tienda en línea**, con carrito e inventario | Cada tienda vende cosas distintas | Si quieres vender productos, usa Shopify. Tenshi vende planes |
| **La factura electrónica oficial** de tu país | Cada país tiene sus reglas | Conectar el servicio que ya usas. Tenshi da un recibo numerado |
| **Un solo panel para varios productos** | Cada SaaS va aparte: más simple y más seguro | Una instalación por producto |
| **Correos desde la dirección de tu cliente** | Cada uno tendría que probar que esa dirección es suya | Los correos llevan su nombre y tu dirección |
| **Una aplicación en las tiendas del teléfono** | Es otro proyecto | La web se abre bien en el teléfono |
| **Idiomas que se escriben de derecha a izquierda** (árabe, hebreo) | Los correos y los recibos no están listos | Los cinco idiomas, u otro que se escriba de izquierda a derecha |
| **Tu idea** | Es lo que te hace distinto | Quien lo construye la hace encima de Tenshi |

## 9. Las preguntas que te harán tus clientes

**¿Pierdo datos si bajo a un plan más pequeño?**
No. No se borra nada. Si tienes 4 personas y el plan pequeño permite 2, la aplicación te pide elegir quién se queda antes de cambiar.

**¿Y si cancelo?**
Siempre puedes cancelar, y conservas el plan hasta el final de lo que pagaste. Después pasas al plan gratis. Lo que no cabe queda **en pausa**: las últimas personas que entraron dejan de entrar, pero su trabajo se queda. Si vuelves al plan grande, regresan solas.

**¿Y si no pago?**
Si la tarjeta falla, se intenta otra vez en los dos días siguientes, y todo sigue funcionando 3 días. Si no se resuelve, pasas al plan gratis, igual que al cancelar. No se borra ningún dato.

**¿Puedes tener clientes que no pagan?**
Sí. Con el plan gratis, o con un plan de cortesía que le das a quien tú quieras.

**¿Tengo que comprar un lugar para cada persona?**
Solo si el plan es por persona. En un plan fijo, entran hasta llegar al límite.

**¿Puedo estar en dos empresas?**
Sí, con el mismo correo y la misma contraseña. Cambias de una a otra con un menú.

**Mi agencia tiene 3 clientes y quiero 5. ¿Qué hago?**
Subes de plan. O pones en pausa uno de los clientes: mientras está en pausa no cuenta, y sus datos se quedan.

**Mi cliente se quiere ir de mi agencia y quedarse con sus cosas.**
Le entregas el espacio: desde ese momento es suyo, con todo adentro, y lo paga él. Tú puedes quedarte ayudando, o salir.

**¿Puedes ver mis cosas?**
El dueño del SaaS puede entrar para ayudarte, con un motivo. Solo mira, salvo que el servicio esté configurado de otra forma, y tú tienes la lista de cada visita.

**¿Y si subes los precios?**
Quien ya paga conserva su precio. El nuevo es para quien llega después.

**¿Me puedes devolver el dinero?**
El dueño del SaaS puede devolver un pago, todo o una parte. Cuándo hacerlo depende de las reglas de cada negocio.

## 10. Qué necesitas para empezar

1. **Una idea y un primer cliente** en mente. Elige el tipo de producto en la [sección 2](#2-qué-tipos-de-producto-puedes-construir).
2. **Alguien que lo construya.** Tenshi trae la base; tu función se programa. Lo puede hacer una persona que programe, también con la ayuda de un asistente de inteligencia artificial: Tenshi trae instrucciones para él.
3. **Un servidor**, un dominio y un servicio de correo.
4. **Una cuenta en una empresa de pagos** (Stripe, PayPal o Tilopay), o solo tu cuenta del banco para empezar con transferencias.
5. **Tus términos y tu política de privacidad.**

Qué decirle a quien lo construye, en una frase: «Quiero un SaaS de *este tipo*, con *estos planes*, en *estos idiomas*». Con eso puede ir a [Modelos de SaaS](SAAS-MODELS.md), y después a [Primeros pasos](GETTING-STARTED.md).
