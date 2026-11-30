# Contributing to Tenshi

Thank you for wanting to help. This page tells you how to set up, how to change the code, and what a good pull request looks like. Tenshi is licensed under **Apache-2.0**: by contributing you agree that your contribution is released under the same license, and you certify it with the [Developer Certificate of Origin](#sign-your-commits-dco) (a `Signed-off-by` line in each commit). There is no CLA to sign.

## Contents

- [Report a problem or an idea](#report-a-problem-or-an-idea)
- [Set up](#set-up)
- [Work on a change](#work-on-a-change)
- [Rules of the code](#rules-of-the-code)
- [Tests](#tests)
- [Documentation rules](#documentation-rules)
- [Commit messages](#commit-messages)
- [Sign your commits (DCO)](#sign-your-commits-dco)
- [Pull request checklist](#pull-request-checklist)
- [Security problems](#security-problems)
- [Code of conduct](#code-of-conduct)
- [License](#license)

## Report a problem or an idea

Open an issue on GitHub (<https://github.com/fabian7593/Tenshi-Backend/issues>). Before you open one, search the existing issues.

- **Bug:** say what you did, what you expected and what happened. Add the version, Node and database versions, and a minimal way to reproduce it (a failing test is the best report). Remove secrets and real data.
- **Idea or feature:** describe the problem first, then your proposed solution. For a big change, open an issue and agree on the direction before you write the code.
- **Security problem:** do **not** open an issue. See [SECURITY.md](SECURITY.md).

## Set up

You need Node.js 22.13 or newer, npm, Git and a MariaDB 11.7+ (only for the integration and e2e tests).

```bash
git clone https://github.com/fabian7593/Tenshi-Backend.git
cd Tenshi-Backend
npm ci
npm run typecheck
npm run test:unit
```

If those pass, you are ready. For a running API follow [Getting started](docs/en/GETTING-STARTED.md); for a test database follow [Testing](docs/en/TESTING.md#start-a-local-mariadb-for-the-tests).

## Work on a change

1. **Fork** the repository and create a branch from `main` with a short name: `fix/login-lock-message`, `feat/uploads-resume`, `docs/testing-page`.
2. Make **small, focused** changes: one idea per pull request.
3. Run the checks (below) on your machine.
4. Push your branch and open a **pull request** against `main`. Say what changed and why, link the issue, and mention anything you were unsure about.
5. CI runs on Node 22, 24 and 26 with MariaDB 11.8. Fix what it reports. A maintainer reviews; answer comments by pushing new commits.

## Rules of the code

The conventions are in **[docs/en/CONVENTIONS.md](docs/en/CONVENTIONS.md)**: layers, module folders, route names, errors, answers, comments, tests and imports. Read it once. The short version:

- `tenshi/` is the **framework**; `src/` is the **application** (a sample). The framework never imports from `src/`.
- Imports use **aliases** (`@TenshiJS/*`, `tenshi/*`, `@index/*`, `@modules/*`, `@entity/*`, `@data/*`), not relative paths that leave the folder. `npm run lint` checks it.
- Layers: routes, controller (thin), service (the rule), repository (the only code that touches the database), adapter. Build the `RequestHandlerBuilder` first in every route handler.
- Comments are in English.
- **Generator first.** A new module, table or endpoint is made with `npm run tenshi generate ...` ([ADR 0019](docs/en/adr/0019-generator-first.md)); do not write generated files by hand. If the generator cannot do what you need, improve the generator.
- After you change a route, run **`npm run contract`**. It regenerates `openapi.json`, the Postman collection and the TypeScript client; a test fails when they are stale.
- A change of a table is a **new migration**. Never edit a migration that was already released.
- **No junk code:** what your change replaces is deleted in the same pull request (dead functions, unused keys, commented-out code, unused messages).
- **No secrets** in code, tests, docs, commit messages or screenshots. Use placeholders and `example.com`.
- New optional heavy dependencies must stay optional ([ADR 0020](docs/en/adr/0020-optional-dependencies.md)).

## Tests

Every change needs tests: the allowed case, each refusal and the empty case. **Never weaken, skip or delete a test** to make it pass.

```bash
npm run typecheck        # types
npm run lint             # repository rules (aliases, unused code, tenshi/ never imports src/)
npm run test:unit        # no database needed; includes the convention tests
npm run test:modules     # only the tests of the core and of the modules your configuration turns on
npm run test:integration # needs a MariaDB test database
npm run test:e2e         # needs a MariaDB test database
npm run test:coverage    # everything, with a coverage report
```

Run `typecheck`, `lint` and `test:unit` before every push. Run the database levels when you touch a repository, a migration or a route. How the database tests find their credentials, which tests are opt-in, and how to write a test for a generated module are explained in [docs/en/TESTING.md](docs/en/TESTING.md).

## Documentation rules

The documentation is part of the product. A pull request that changes behaviour should change its guide.

- Guides live in `docs/en/` (English). Spanish files in `docs/es/` use **the same file names and the same structure** as `docs/en/`. When you change one language, update the other, or say in the pull request that a translation is missing. A consistency test (`DocsConsistency`) checks that the two languages have the same files and the same shape.
- Every **module guide** (`docs/en/modules/*.md`, `docs/en/core/*.md`) uses the **same 8 sections, in this order**: 1. What it is and what it is for, 2. A small, complete example, 3. How it works inside, 4. Why it was built this way, 5. What it protects, 6. Study the tests, 7. For interviews, 8. Try it yourself. The other pages (this one, deployment, testing...) have a title, a **Contents** list and a navigation line at the end.
- Write in **simple English**: short paragraphs, tables, an example **before** the theory.
- JSON in a guide must be **real**: copy it from a test or from a real response, with tokens replaced by placeholders such as `"<access-token>"`.
- Test names in "Study the tests" must exist: check them with a search; do not invent them.
- Keep the docs generic: no machine paths, no private names, no real emails or secrets. Use `example.com`, `{{token}}` and `<your-db>`.
- A command in "Try it yourself" must work as written; check that the script exists in `package.json`.
- Update [CHANGELOG.md](CHANGELOG.md) for anything a user of Tenshi would notice.

## Commit messages

Short, in English, in the imperative, one change per commit.

```text
Fix account lock message for locked users

The 401 answer now carries Retry-After, as the guide says.
```

- The first line is at most about 70 characters and says **what** changed. The body (optional) says **why**.
- You may use a prefix such as `fix:`, `feat:`, `docs:`, `test:`, `refactor:` or `chore:`, but be consistent inside a pull request.
- One commit should not mix a formatting change with a behaviour change.
- Every commit ends with a `Signed-off-by` line (see the next section).

## Sign your commits (DCO)

Tenshi uses the **Developer Certificate of Origin (DCO)** instead of a Contributor License Agreement: you do not sign any paper, you only certify, in every commit, that you have the right to send that code. You do it with a line at the end of the commit message:

```text
Signed-off-by: Your Name <you@example.com>
```

`git` writes it for you with the `-s` flag:

```bash
git commit -s -m "Fix account lock message for locked users"
```

Use your real name and an address you can be reached at; the line becomes part of the public history. To sign off commits you already made: `git commit --amend --signoff` for the last one, or `git rebase --signoff main` for the whole branch (then `git push --force-with-lease`). The CI checks it in every pull request (`.github/scripts/check-dco.js`: it only runs `git`, it uses no service) and tells you which commits miss the line. Merge commits and bots are not checked.

The text you certify is the DCO 1.1, also at <https://developercertificate.org/>:

```text
Developer Certificate of Origin
Version 1.1

Copyright (C) 2004, 2006 The Linux Foundation and its contributors.

Everyone is permitted to copy and distribute verbatim copies of this
license document, but changing it is not allowed.


Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I
    have the right to submit it under the open source license
    indicated in the file; or

(b) The contribution is based upon previous work that, to the best
    of my knowledge, is covered under an appropriate open source
    license and I have the right under that license to submit that
    work with modifications, whether created in whole or in part
    by me, under the same open source license (unless I am
    permitted to submit under a different license), as indicated
    in the file; or

(c) The contribution was provided directly to me by some other
    person who certified (a), (b) or (c) and I have not modified
    it.

(d) I understand and agree that this project and the contribution
    are public and that a record of the contribution (including all
    personal information I submit with it, including my sign-off) is
    maintained indefinitely and may be redistributed consistent with
    this project or the open source license(s) involved.
```

**En español.** Tenshi usa el **Certificado de Origen del Desarrollador (DCO)** y no un acuerdo de licencia (CLA): no firmas ningún papel, solo certificas en cada commit que tienes derecho a enviar ese código. Se hace con una línea al final del mensaje del commit, `Signed-off-by: Tu Nombre <tu@example.com>`, que `git` escribe con `git commit -s`. Para firmar commits que ya hiciste: `git commit --amend --signoff` (el último) o `git rebase --signoff main` (toda la rama) y luego `git push --force-with-lease`. El CI revisa en cada pull request que todos los commits la traigan (solo usa `git`, ningún servicio con cuenta) y dice cuáles faltan. Usa tu nombre real y una dirección donde se te pueda escribir: la línea queda en el historial público. El texto que certificas es el DCO 1.1, en inglés arriba y en <https://developercertificate.org/>.

## Pull request checklist

- [ ] Every commit has a `Signed-off-by` line (`git commit -s`).
- [ ] `npm run typecheck`, `npm run lint` and the tests pass; new code has tests.
- [ ] `npm run tenshi map` was run after you added or changed a module, route, table or test (a test fails when `.tenshi/map.md` is old).
- [ ] `npm run contract -- --check` passes (or you ran `npm run contract` after changing a route).
- [ ] The generator was used for new modules, tables and endpoints.
- [ ] Imports use aliases; `tenshi/` does not import `src/`; comments are in English.
- [ ] No dead code, no secrets, no machine paths or private names.
- [ ] The guide and the changelog are updated; the Spanish copy too, or the missing translation is mentioned.

## Security problems

Report them privately as described in [SECURITY.md](SECURITY.md).

## Code of conduct

Everyone who takes part (issues, pull requests, discussions) follows the [Code of Conduct](CODE_OF_CONDUCT.md), which is the [Contributor Covenant](https://www.contributor-covenant.org/version/2/1/code_of_conduct/) 2.1: be respectful and constructive, no harassment, no personal attacks, assume good intent. Report a problem with a person's behaviour privately, through the private reports of GitHub (Security, then Report a vulnerability) or by contacting the maintainers on GitHub, as the Code of Conduct says. There is no email address.

## License

Tenshi is licensed under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) (see the `LICENSE` file). Contributions are accepted under the same license.
