# 0006. Un ledger de créditos en el que solo se agregan filas

> English: [docs/en/adr/0006-append-only-credit-ledger.md](../../en/adr/0006-append-only-credit-ledger.md)

**Estado:** aceptada

## Contexto

El uso de IA se paga con créditos (de un plan, de un paquete comprado o de un ajuste de un administrador). Los saldos que se comportan como dinero necesitan un registro de auditoría, deben sobrevivir a reintentos y a la concurrencia, y deben poder explicarse meses después («¿por qué mi saldo es 40?»).

## Decisión

- Cada movimiento es una **fila de `credit_ledger` que solo se inserta**: tipo, monto, saldo posterior, motivo, referencia, `created_by` y una **`idempotency_key` única**. El código no tiene ningún `UPDATE` ni `DELETE` sobre el ledger, ni una ruta `PUT`/`PATCH`/`DELETE` para él (una prueba lo comprueba).
- La fila de la billetera (`balance`, `reserved`) es una suma en caché. Disponible = `balance - reserved` = la suma del ledger. Las pruebas de integración verifican en cada paso que la billetera es igual al ledger.
- Cada operación es una transacción con la billetera bloqueada (`FOR UPDATE`; después la reserva o el lote, siempre en ese orden). El consumo, el vencimiento, los reembolsos y los ajustes negativos se limitan a lo disponible, así que el saldo **nunca baja de 0**.
- Como el ledger no se puede editar, lo que queda de cada periodo o paquete se lleva en otra tabla, **`credit_lots`**. El consumo toma primero lo que vence antes (el periodo) y al final lo que no vence (paquetes, ajustes).
- Una llamada de IA **reserva** una estimación antes de ejecutarse y **liquida** con el uso real después. Las reservas abandonadas vencen mediante un trabajo («job»).
- Al borrar una cuenta se anonimiza la billetera, no las filas del ledger, que solo apuntan a la billetera.

## Alternativas consideradas

- **Una sola columna de saldo actualizada en el mismo lugar.** Es simple, pero no deja historial y es fácil de corromper con concurrencia.
- **Una tabla de transacciones editable con correcciones por actualización.** Los auditores no pueden confiar en un historial que puede cambiar.
- **Event sourcing para todo.** Demasiado pesado; aquí el ledger es la fuente de la verdad solo para los créditos.

## Consecuencias

- Toda corrección es una fila nueva (un ajuste). Soporte siempre puede rastrear un saldo.
- `credit_ledger.id` es un `INT UNSIGNED` (unos 4290 millones de filas; cada llamada de IA escribe unas tres filas): un límite que conviene vigilar.
- Tablas extra (billeteras, lotes, reservas) y un trabajo que las hace vencer (`tenshi:credits`).

## Guías y pruebas relacionadas

- [Créditos de IA](../modules/credits.md), [Facturación](../modules/billing.md), [ADR 0005](0005-mandatory-idempotency-key.md), [ADR 0007](0007-402-insufficient-credits.md)
- `test/unit/Credits.test.ts`, `test/integration/Credits.test.ts`, `test/e2e/Credits.e2e.test.ts`
