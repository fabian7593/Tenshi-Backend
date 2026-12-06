/*
    The two ways `npm run tenancy:to-multi` can organize an application that has accounts already
    (see tenshi/tenancy/TenancyMigration.ts):

      shared    one organization for everybody (an internal app: one team, one company)
      per-user  one organization per account (a SaaS whose customers each become the owner of their own organization)

    The command does not pick one for you: a wrong choice puts every customer in the same organization.
*/

export type TenancyStrategy = "shared" | "per-user";

/** The values of --strategy. */
export const TENANCY_STRATEGIES: readonly TenancyStrategy[] = ["shared", "per-user"];

/** Both options in one line each (the question of the terminal and the message without one). */
export const STRATEGY_HELP =
    '  shared    one organization for everybody (an internal app: one team). Its owner is a super admin (--owner, --name).\n' +
    '  per-user  one organization per account (a SaaS: every customer owns its own, with its plan, credits and data).';

/** The strategy written in --strategy=<value>: null when it was not given; an Error that lists the valid values otherwise. */
export function parseStrategy(value: string | null): TenancyStrategy | null {
    if (value === null) return null;
    const found = TENANCY_STRATEGIES.find(strategy => strategy === value.trim().toLowerCase());
    if (!found) {
        throw new Error(`--strategy="${value.slice(0, 40)}" is not valid: use --strategy=shared or --strategy=per-user.\n${STRATEGY_HELP}`);
    }
    return found;
}

/**
 * The strategy of the run: the one of --strategy, else (a terminal) the one the person answers, else (no terminal)
 * an Error that names both options. [ask] writes the question and returns the answer.
 */
export async function chooseStrategy(value: string | null, io: { interactive: boolean; ask: (question: string) => Promise<string> }): Promise<TenancyStrategy> {
    const given = parseStrategy(value);
    if (given !== null) return given;
    if (!io.interactive) {
        throw new Error(`Choose how the accounts are organized with --strategy=shared or --strategy=per-user:\n${STRATEGY_HELP}\n` +
            "See docs/en/PRODUCT-SHAPES.md (Which one do I pick?). Nothing was changed.");
    }
    const answer = (await io.ask(`How are the accounts organized?\n${STRATEGY_HELP}\nWrite "shared" or "per-user": `)).trim().toLowerCase();
    const chosen = parseStrategy(answer === "" ? null : answer);
    if (chosen === null) throw new Error('No strategy chosen: write "shared" or "per-user". Nothing was changed.');
    return chosen;
}
