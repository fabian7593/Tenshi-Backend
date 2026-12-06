# 0023. Login providers as a registry (Strategy + Registry)

**Status:** accepted

## Context

In 2.0 the social login knew three providers by name: a closed list (`KNOWN_OAUTH_PROVIDERS`), a `switch` in the factory that built the adapter, a closed type (`OAuthProviderKind`) and the list the capabilities and the startup guard walked. Adding a provider meant editing four places of the framework, and a project that uses Tenshi could not add its own (a company identity provider, a regional one) without forking it. At the same time the core (routes, accounts, sessions, 2FA) does not care **which** provider authenticated a person: it needs a name, an address to send the browser to, and "who is this person" at the end.

## Decision

- **A provider is a definition registered in one place.** `registerOAuthProvider(definition)` (`tenshi/oauth/OAuthProviderRegistry.ts`) takes the `name` (`[a-z0-9][a-z0-9_-]{1,29}`), a free text `kind`, the default addresses and scopes, `create(settings, dependencies)` that returns an `IOAuthProvider`, and optionally `trustsEmail(profile)` and a `label` for emails. Google, GitHub and LinkedIn are registered the same way when the module loads: they have no privileged path.
- **Strategy:** the adapter (`IOAuthProvider`: `authorizationUrl` and `exchangeCode`) is the interchangeable part; `OidcProvider` already does the work of every OpenID Connect provider, so a new one is a few lines. **Registry:** the factory, `resolveOAuthProvider`, the capabilities and `StartupGuard` ask the registry; none of them names a provider.
- **The configuration is by name, not by provider.** `OAUTH.PROVIDERS.<NAME>` and `TENSHI_OAUTH_<NAME>_CLIENT_ID|CLIENT_SECRET|REDIRECT_URI` work for every registered provider (`-` of the name is written `_`).
- **The registry protects the routes.** It rejects a name that is not valid, a **reserved** one (the segments of `/auth/oauth`: `identities`, `exchange`, `link`, `start`, `callback`, `confirm`, `unlink`), a name registered twice and two names that would share a configuration key. Each rejection is an error that says what to change.
- **Registration happens at startup, in code.** The project calls `registerOAuthProvider` before the server starts; in production `StartupGuard` refuses a provider that the configuration turns on but nobody registered.
- **No new provider comes with this decision.** Google, GitHub and LinkedIn stay the only ones that Tenshi ships.

## Alternatives considered

- **Keep the closed list and add providers by editing the framework.** Simple, and what 2.0 did, but every provider is a framework release and a project cannot have its own.
- **A plugin folder scanned at startup (`providers/*.ts`).** Hidden magic: the load order, the errors of a bad file and the typing of the definition are all harder to see than one explicit call. A project can still do its own scan and call `registerOAuthProvider`.
- **Configuration only (a generic OIDC provider described by the JSON: issuer, endpoints).** It covers the common case without code, but not GitHub-like providers (OAuth 2 with its own API) and gives no place for `trustsEmail` or a custom profile. The registry can hold such a generic definition later without a change of the core.
- **Use Passport.js or Auth.js directly.** Both are large, bring their own session and user model, and Tenshi already has its sessions, 2FA and accounts. We took their idea (strategies in a registry), not their code.

## Consequences

- A project adds a login provider without editing Tenshi; the core is not touched. The cost: a project that registers one owns its correctness (the checks of an OpenID Connect token are in `OidcProvider`, a non-OIDC adapter must verify what the provider says).
- `KNOWN_OAUTH_PROVIDERS`, `OAuthProviderKind`, `IOAuthProvider.usesOpenIdConnect` and the setting `USERINFO_URL` disappear (nothing used them): a 2.1 change that is listed in `UPGRADING`.
- The name of a provider is stored in `oauth_identities.provider` (30 characters) and is part of the URL, so renaming a registered provider orphans its identities: treat the name as part of the contract.
- The registry is global to the process (a module-level map), like the registry of emails. Tests that register one must remove it (`unregisterOAuthProvider`).

## Related guides and tests

- [Authentication and OAuth](../modules/auth.md) (register your own provider, the link flow, the error codes), [Configuration](../CONFIGURATION.md) (`OAUTH.*`), [Upgrading](../UPGRADING.md)
- `test/unit/OAuthProviders.test.ts`, `test/e2e/OAuth.e2e.test.ts`
