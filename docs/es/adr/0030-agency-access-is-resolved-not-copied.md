# 0030. Agencias: el acceso del equipo se resuelve al entrar y nunca se copia, y hay un solo nivel

> English: [0030-agency-access-is-resolved-not-copied.md](../../en/adr/0030-agency-access-is-resolved-not-copied.md)

**Estado:** aceptada

## Contexto

Una agencia atiende a muchos clientes y le da a cada uno un espacio de trabajo. Su equipo debe trabajar en los espacios de sus clientes, la gente del cliente no debe ver la agencia, y la agencia debe poder entregar un espacio. La primera idea de todo equipo es **copiar** a la gente de la agencia a cada espacio como miembros. Es simple de leer y falla de cuatro maneras: sacar a una persona de la agencia deja una fila en cada espacio, un admin del cliente puede editar o quitar a una persona de la agencia (y verla), el conteo de miembros del cliente crece con extraños, y un cambio de regla obliga a reescribir miles de filas.

## Decisión

- **La membresía se resuelve, no se materializa.** Cuando una persona entra a un espacio, el backend calcula el rol con tres hechos: miembro activo de la agencia con rol R, una regla R a W y un alcance (`all`, o `assigned` con una asignación por persona y espacio) que llega al espacio. No se escribe nada en `organization_members`. Si hay membresía directa, gana.
- **La revocación es inmediata.** Todo cambio que pueda quitar acceso (sacar o cambiar a la persona en la agencia, una regla, una asignación, un traspaso, una suspensión o cierre de la agencia) termina las sesiones de las personas afectadas dentro de los espacios en la misma operación; su token responde `401` al instante.
- **La agencia queda fuera de los datos del cliente.** La gente de la agencia no tiene filas directas en un espacio (agregarla es `404`, aceptar una invitación es `409 agency_member`, una fila vieja queda oculta y no se puede cambiar). La gente del cliente nunca ve la agencia, otros clientes ni miembros de la agencia en ninguna ruta; las rutas de agencia responden `404` dentro de un espacio.
- **Un solo nivel.** Un espacio no tiene hijos y una agencia nunca es hija. La resolución es un solo join y el aislamiento es fácil de probar. Agencias anidadas son otro producto.
- **Una regla nunca da dueño y no puede escalar.** El rol de origen está por debajo del nivel del autor, el rol destino es uno que una empresa puede dar (`is_org_assignable`), estrictamente por debajo del autor y sin ningún permiso que el autor no tenga; el alcance `all` exige el permiso con alcance `all`.
- **Un espacio es un inquilino propio y nace vacío.** Sin miembros ni dueño: el dueño de la agencia entra por una regla como cualquiera. La agencia «es dueña» por `created_by` y `parent_id`.
- **El traspaso es en dos pasos y por escrito.** El dueño de la agencia confirma con el nombre exacto y nombra a una persona del cliente como nuevo dueño (auditado, sin borrar nada); desde ahí la agencia no tiene acceso hasta que el cliente decida: se queda como colaboradora con un rol menor, o se va (`parent_id` queda en `null`). La decisión es del cliente, porque ahora es el dueño.
- **El modo de cobro queda fijo por espacio.** `billing_mode` se guarda al crear, así que cambiar `TENANCY.SUB_ACCOUNT_BILLING` solo aplica a lo que viene. Con `parent` los límites son por espacio y el límite de plan `client_workspaces` es opt-in (ausente significa 0): un plan de agencia debe decir cuántos cubre.
- **La marca se resuelve al leer.** Un espacio nunca copia la llave del logo de la agencia (una llave copiada se rompería cuando la agencia cambie su logo y el archivo viejo se borre); su logo propio gana.

- **Endurecimiento tras la revisión de seguridad.** Una persona de la agencia nunca entra por una fila directa mientras la agencia es dueña del espacio (se ignora y el traspaso la quita; después del traspaso toda fila directa es del cliente, así la agencia no puede ocultar al dueño de su cliente); el rol de colaborador limita el **nivel y los permisos**; el refresh resuelve el acceso otra vez (y actualiza la agencia que dejó entrar a la sesión), así la revocación no depende solo de terminar sesiones; el inicio de sesión nunca entra a un espacio por la agencia; el cambio de empresa lee el acceso dentro de la transacción con todas las lecturas con bloqueo, en un orden fijo (empresa, agencia, membresías, reglas, asignaciones y, al final, la sesión que reemplaza); las sesiones guardan la agencia que las dejó entrar (la columna y su índice son migraciones del módulo de auth); los autores que son de la agencia salen null para el cliente; el límite de plan aplica en los dos modos de cobro (tope de configuración sin billing) y un espacio de la agencia no tiene prueba gratis.
- **El traspaso va a un miembro.** El nuevo dueño debe ser ya miembro activo y directo del espacio (invitado y aceptado), indicado por `email` o `user_id`. Una persona que no es miembro y un email sin cuenta reciben la misma `400 not_a_member`, así la respuesta nunca dice qué cuentas existen. Entregar una empresa a alguien que no aceptó nada, con un id que la agencia no tiene cómo conocer, no es lo que hacen GitHub ni Atlassian. El nuevo dueño además cuenta contra `TENANCY.MAX_OWNED_ORGANIZATIONS`, en este traspaso y en `transfer_ownership`, así el tope vale por cualquier camino por el que una empresa recibe dueño.

## Alternativas consideradas

- **Copiar a la gente de la agencia como miembros de cada espacio.** Los cuatro problemas de arriba; la fuga hacia el cliente es el peor.
- **Copiar las membresías pero ocultarlas.** Toda consulta que liste, cuente o autorice miembros necesitaría la excepción: un olvido es una fuga.
- **Un rol compartido «agency» dentro del espacio.** Es una membresía disfrazada, con el mismo problema de limpieza.
- **Varios niveles (agencia de agencias).** Vuelve el acceso una búsqueda recursiva y el cobro un árbol; todavía nadie lo pide.
- **Que la agencia conserve el acceso tras un traspaso.** El nuevo dueño no controlaría su propia empresa.
- **Cambiar el modo de cobro de los espacios viejos al cambiar el interruptor.** Una agencia vería cambiar su factura por editar un archivo de configuración.

## Consecuencias

- Crear un espacio es barato (no hay filas que sembrar) y el equipo de la agencia es un conjunto de reglas fácil de leer.
- Todo lugar que revisa la membresía de una persona pasa por la misma resolución (`effectiveMembershipIn`); una ruta nueva que lea miembros debe usar `hiddenAgencyPeopleSql`.
- La agencia solo ve datos del cliente mientras una regla los alcance; tras un traspaso, el cliente tiene el interruptor.
- La invalidación es terminando sesiones: la persona dentro de un espacio ve un `401` y vuelve a entrar.
