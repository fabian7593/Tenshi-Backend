/*
    Metrics that are a COUNT of what exists now (a stock), not a counter of what was consumed: the members of a company (its
    seats) and the client workspaces of an agency. Their limits are checked where the rows are made (OrganizationSeats,
    AgencyService), and GET /me/usage must show that same count, so the module that owns the rows registers here how to count
    them. A metric without a counter here is read from the consumption counters, as before.

        registerLiveUsage("members", async (organizationId) => ...);

    Registering only stores a function: nothing touches the database until GET /me/usage asks.

    A stock of an organization has no meaning in single mode (each metric is then a counter); 3.1.9: a stock that a person
    has too (the sources of the RAG) is registered with { everyMode: true }, and in single mode it counts for the person.
*/

/** How many [metric] the owner [ownerId] holds now: the organization (or, with everyMode, the person in single mode). */
export type LiveCounter = (ownerId: string) => Promise<number>;

const counters = new Map<string, { counter: LiveCounter; everyMode: boolean }>();

/** [counter] counts [metric] from now on (the last registration wins). everyMode: it counts in single mode too. */
export function registerLiveUsage(metric: string, counter: LiveCounter, options: { everyMode?: boolean } = {}): void {
    counters.set(metric, { counter, everyMode: options.everyMode === true });
}

/** The counter of [metric], or undefined when it is a consumption metric (or, in [singleMode], a stock of organizations only). */
export function liveCounterOf(metric: string, singleMode: boolean = false): LiveCounter | undefined {
    const entry = counters.get(metric);
    if (entry === undefined || (singleMode && !entry.everyMode)) return undefined;
    return entry.counter;
}
