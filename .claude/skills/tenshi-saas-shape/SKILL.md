---
name: tenshi-saas-shape
description: Choose the model of a SaaS and set its switches. Use when the user describes the product they want to build, does not know which model fits ("like Slack or like GoHighLevel?"), asks who signs in and who pays, or wants to change companies, seats, agencies, the brand of each company, white label or custom domains. Interviews, recommends one model with its pros and cons, and writes the switches with `npm run tenshi config set`.
---

# Choose the shape of the SaaS

Follow the conventions of Tenshi (docs/en/CONVENTIONS.md). Two questions decide the shape: **who signs in** and **who pays**.
The guide is `docs/en/SAAS-MODELS.md` (`docs/es/` for a Spanish speaker): read only the section of the model you recommend.

## Rules (always)

1. **Script first, LLM second.** `npm run tenshi config set` writes the configuration and checks it as the start does.
   Do not edit `tenshi-config*.json` by hand.
2. **Never a secret.** You do not ask for one, read one or write one, and you do not open `.env`.
3. **Never delete data.** A switch that is off keeps its rows. Accounts that exist move with their own command (step 5).
4. **One question at a time**, in the language of the user, with your recommendation and why. Skip what they already said.
5. **Use the aliases** (`@TenshiJS/*`, `@modules/*`, `@entity/*`, `@index/*`) if you write code.

## Steps

1. **See what there is:** `npm run tenshi config get -- TENANCY MODULES.organizations MODULES.billing`.
2. **Ask what they want to build.** If they give no example, or say "I don't know", offer these and ask which one is closest:

   | Like | How it works | Model |
   |---|---|---|
   | Midjourney, a habit tracker | One person uses it and pays alone | `personal` |
   | Slack, GitHub | A company pays and invites its team; one person can be in several | `team` |
   | Notion, Canva | The same, and one person alone can buy it too | `team-solo`: a plan with `members: 1` |
   | GoHighLevel | An agency pays; each of its clients signs in to a space of its own | `agency` |
   | Mailchimp, Hootsuite | A company handles many brands or stores, and nobody from them signs in | `team` and a table of yours, with a limit of the plan (`--plan-limit=brands` in the generator) |

   **Which one do I choose?** Agency or a table of brands: does the client sign in? Yes, `agency`; no, the table, which is
   much simpler. Still not sure: the simplest that covers the **first ten customers**. `personal` becomes companies later
   without losing data.
3. **Ask only what that model has:**
   - Who pays for each workspace (agency)? `parent`, the agency pays one bill (recommended), or `each` when the client is the
     real customer. The plan needs the limit `client_workspaces`.
   - Does the plan limit how many people a company has? Yes by default (`TENANCY.SEATS`, limit `members`). A price per person needs it.
   - Does each customer see its own brand? `off` (recommended to start), `basic` (logo and color, what most products sell in
     the middle plan) or `white_label` (your brand disappears: for agencies, in the top plan).
   - The app on the domain of the customer (`app.acme.com`)? Only with `white_label`, and it needs the address the DNS
     records point to (`TENANCY.CUSTOM_DOMAIN_TARGET`).
   - Who creates companies, and does each one make its own roles? Anybody and no, unless they need it.
4. **Recommend one model** in a few lines: a real product that works like that, two pros, the cons, what it will not do
   (section 5 of the guide) and the exact switches. Ask for a clear yes.

   | Model | Switches |
   |---|---|
   | `personal` | `TENANCY.MODE=single` |
   | `team`, `team-solo` | `MODULES.organizations=true TENANCY.MODE=multi TENANCY.SIGNUP_CREATES_ORGANIZATION=true TENANCY.SEATS=true` |
   | `agency` | The ones of `team` and `TENANCY.SUB_ACCOUNTS=true TENANCY.SUB_ACCOUNT_BILLING=parent TENANCY.SUB_ACCOUNT_CREDITS=shared` |
   | Brand | `TENANCY.ORG_BRANDING=basic`, or `white_label`; with a domain, also `TENANCY.CUSTOM_DOMAINS=true TENANCY.CUSTOM_DOMAIN_TARGET=<host>` |
   | Companies | `TENANCY.USERS_CAN_CREATE_ORGANIZATIONS=false` (only you create them), `TENANCY.ORG_CUSTOM_ROLES=true` (roles of their own) |
5. **Write it.**
   - The project is being created (you come from `tenshi-init`): put `shape`, `tenancy` and `customRoles` in the answers file
     and go back. The switches the installer does not ask (who pays, brand, domain) are written after the install.
   - The project exists: `npm run tenshi config set -- KEY=value KEY=value --dry-run`, show the before and after, ask for a yes,
     and run it again without `--dry-run`. `--env=<name>` writes the file of another environment; ask which ones.
   - It has accounts and the mode changes: look first with `npm run tenancy:status`. Then the **user** runs
     `npm run tenancy:to-multi -- --strategy=per-user` (each customer gets a company) or `--strategy=shared` (one company for all).
     It makes a backup and asks for a written confirmation; after it, write `TENANCY.MODE`.
6. **Finish:** `npm run setup` if a module was turned on, restart, and the skill `tenshi-verify`. Say what is left:
   - the limits (`members`, `client_workspaces`) and the features (`branding`, `white_label`, `custom_domain`) are part of the
     plans: skill `tenshi-billing-setup`;
   - the web follows the switches by itself (`GET /app/capabilities`); its texts and its home page are changed with the skills
     of the web project.
