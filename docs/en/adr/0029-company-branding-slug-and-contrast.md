# 0029. Company branding: the plan decides the level, the slug is stable and held after it is given up, and the color must pass a contrast check

**Status:** accepted

## Context

`TENANCY.ORG_BRANDING` existed since 2.1j but nothing read it. A SaaS that sells to companies needs three things from it: a company shows its logo and color (basic), an agency can hide the SaaS's brand and have its own address (white label), and neither can break the app or open a hole. The questions that had no obvious answer: who decides what a company may use (the switch or the plan), how the address of a company is kept so an old link never opens somebody else's page, what makes a color acceptable, and how a logo is stored without trusting what the browser says.

## Decision

- **The switch and the plan decide together.** The switch (`off`, `basic`, `white_label`) says what the deployment offers; the plan features `branding` and `white_label` say what each company bought. The level is the lower of the two: `white_label` with a plan that has only `branding` is `basic`. Without the billing module the switch alone decides. **What a company saved is never erased** when its plan goes down: it stops applying and comes back with the plan, so a downgrade is reversible and nobody loses a logo for a late payment.
- **Capabilities say the mode, not the plan.** `GET /app/capabilities` is public and cached, so it cannot know a company. The level and the features of the company are in `GET /organization/branding`, and what applies is in `GET /me/context` (`branding`).
- **The slug is unique, stable and generated.** It is drawn from the name (plus the first characters of the id when the name is taken, short or reserved) when the company is created (and by the migration for the existing ones, oldest first), so renaming never changes it and two companies never collide. 3 to 40 characters, `a-z0-9` and single hyphens, not a reserved word. A unique index decides a race.
- **A given-up slug is held 90 days for other companies.** The old slug goes to `organization_retired_slugs`. Another company asking for it gets `409 slug_retired` with the date it is free; the same company may take it back. Why: if company A gives up `acme` and company B takes it the next minute, every old link, bookmark and email of A opens B's page (a phishing door). 90 days is long enough for the old links to die out and short enough that a name is not lost forever. A closed company keeps its slug for good.
- **The public read is deliberately small and uniform.** `GET /organization/branding/public?slug=` needs the API key but no token, answers only what a stranger may see (`display_name`, `logo_url`, `accent_color`, `hide_powered_by`), and answers the **same `404`** for a missing slug, a closed company, a company whose plan does not give `white_label` and a bad slug, so it cannot be used to find out which companies exist or what they pay.
- **The accent color must be readable.** The color is checked with the WCAG 2.x relative luminance: at least **3:1** against the light background `#ffffff` and the dark `#17131f` (the level AA for non-text elements: buttons, focus rings, icons), and the text on it, black or white (the higher contrast), at least **4.5:1**. A failure is `400 low_contrast` with the reason per theme. Why not leave it to the company: a white accent on a white page makes the buttons invisible, and the support ticket lands on the SaaS, not on the company.
- **The logo is copied and read by its bytes.** The person uploads it with the uploads module; Tenshi checks it is theirs, finished and a real PNG, JPEG or WebP **by reading the file** (never by trusting the content type), at most 512 KB and 64 to 2048 pixels per side, and **copies** it to `organization-logos/<random>.<ext>`. Why a copy: the logo must not vanish when the upload is deleted, and the public address carries no company id. Why not SVG: it can carry scripts.
- **No new permission.** `organization.update` already means "may change the company". A second permission would be one more thing to explain for a feature that is a few fields of the same screen.
- **The sender name, not the address.** With the `white_label` level the invitation email comes from "Company name"; the address stays the app's, because sending as another domain fails SPF and DKIM.

## Alternatives considered

- **Only the switch, no plan features.** Simpler, but then white label cannot be sold as a premium feature, and that is how the business is usually built.
- **Erase the branding when the plan goes down.** Cleaner data, but it punishes a late payment with a loss that cannot be undone.
- **Capabilities per company.** They are public and cached; making them depend on the caller breaks both.
- **Let the company choose any slug at once, forever.** Squatting and takeover of old links. A permanent block would lose good names forever; 90 days is the middle.
- **A fixed minimum on the color's lightness instead of a contrast ratio.** It is wrong for some hues; the ratio is the standard that accessibility audits use.
- **Link the logo to the upload.** The logo would break the day the person deletes the upload or leaves the company.
- **A custom domain for the company.** It needs DNS, certificates and cookies per domain; it is a later phase. The slug is the first step and does not close that door.

## Consequences

- A project with `white_label` must give the feature `white_label` to a plan, or no company has it.
- A color that is very light or very dark is refused; the accent that works in both themes is a mid tone (the default dark-theme sky blue `#38bdf8` fails on white).
- When a logo is replaced or removed, its old file is deleted after the commit (best effort: a failure is logged as ERROR with the key, the request still succeeds).
- Reserved words and the 90 days are constants of the code; changing them is a code change, not a setting.
- The slug is public: it is chosen by the company and must not contain anything private.
- Companies that existed before get a slug from the migration; a name with no usable letters gets `org-` plus a part of the id.
