/*
    Metrics that are a COUNT of what exists now (a stock), not a counter of what was consumed: the members of a company (its
    seats) and the client workspaces of an agency. Their limits are checked where the rows are made (OrganizationSeats,
    AgencyService), and GET /me/usage must show that same count, so the module that owns the rows registers here how to count
    them. A metric without a counter here is read from the consumption counters, as before.

        registerLiveUsage("members", async (organizationId) => ...);

    Registering only stores a function: nothing touches the database until GET /me/usage asks.
*/

/** How many [metric] the organization [ownerId] holds now. */
export type LiveCounter = (ownerId: string) => Promise<number>;

const counters = new Map<string, LiveCounter>();

/** [counter] counts [metric] from now on (the last registration wins). */
export function registerLiveUsage(metric: string, counter: LiveCounter): void {
    counters.set(metric, counter);
}

/** The counter of [metric], or undefined when it is a consumption metric. */
export function liveCounterOf(metric: string): LiveCounter | undefined {
    return counters.get(metric);
}
