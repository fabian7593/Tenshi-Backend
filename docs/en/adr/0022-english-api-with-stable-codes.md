# 0022. The API speaks English, with stable codes the client translates

**Status:** accepted

## Context

The API had started to translate its messages (`info`) with the `Accept-Language` header, and some errors carried technical names: a column, an internal field, the number of an engine error. A text written for a developer ended up in front of a person, and it showed details of the inside. Large public APIs return a **stable code that a program reads** plus an English message for developers; the client chooses the words its users see.

## Decision

- **`info` is English only and for developers.** API messages are not translated (there is no Spanish file of messages). `Accept-Language` is only used for content the backend itself delivers to a person: emails, notifications and the names of the permissions.
- **Every error a client must react to carries a stable code:**
  - `data.reason` for a rule that said no (`seats_limit`, `custom_roles_disabled`, `last_owner`...);
  - `data.errors: [{ field, code, params? }]` for validation, with a closed list of codes: `required`, `invalid`, `too_long`, `too_short`, `not_found`, `out_of_range`, `format`, `duplicate`. `params` carries the facts the client puts in its text (`{ max: 150 }`), never a secret.
- One helper builds them (`tenshi/errors/FieldErrors.ts`); nothing else makes the list.
- **A database error never reaches the client as it is.** It is mapped to our own codes (`duplicate`, `too_long`, `required`, `invalid_reference`, `conflict`), and a field is named only when the client sent it. Anything else is a generic `500` with an error reference; the technical text goes only to the log.
- The web, and any client, keeps a table code → text per language. It never shows `info` nor a field name to a person.

## Alternatives considered

- **Translate `info` in the backend** (what 2.1i did for Spanish). Every client gets one wording, the backend must ship every language, and the logs and support tickets mix languages.
- **RFC 9457 (`application/problem+json`).** A good standard; Tenshi keeps its envelope `{ status, info, data }` for compatibility with 1.x, and `data.reason` / `data.errors` play the role of `type` and of the list of errors. It can be offered later as a second format.
- **Free text only.** Clients would have to parse English sentences, and any rewording would break them.

## Consequences

- A new code is part of the contract: it needs an entry in the client's table, and renaming it is a breaking change (messages can be reworded freely).
- The client is responsible for the words a person reads, in every language it supports.
- Security improves: no column, table, engine number or stack ever leaves the server.

## Related guides and tests

- [Conventions](../CONVENTIONS.md) (errors), [Roles and permissions](../modules/roles-and-permissions.md), [Multi-tenant](../modules/multi-tenant.md)
- `test/unit/FieldErrors.test.ts`, `test/unit/DatabaseErrorCodes.test.ts`, `test/unit/HttpAction.test.ts`, `test/unit/MessagesConsistency.test.ts`
