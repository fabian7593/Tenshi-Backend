import { RedisClientLike } from '@TenshiJS/cache/backends/RedisCacheBackend';

/**
 * A Redis client in memory with the commands the cache driver uses (strings with ttl, sets, SCAN).
 * Keys do not expire by themselves: the tests read the ttl that was set with ttlOf().
 */
export class FakeRedis implements RedisClientLike {
    private readonly strings = new Map<string, string>();
    private readonly sets = new Map<string, Set<string>>();
    private readonly ttls = new Map<string, number>();
    /** The size of every DEL that arrived */
    readonly deleteCalls: number[] = [];
    readonly quit = jest.fn(async () => 'OK');

    /** @param scanPage how many keys one SCAN call answers (the real one answers about COUNT) */
    constructor(private readonly scanPage: number = 10) {}

    has(key: string): boolean {
        return this.strings.has(key) || this.sets.has(key);
    }

    /** The ttl in seconds like Redis answers it: -2 missing, -1 without expiry. */
    ttlOf(key: string): number {
        return this.has(key) ? (this.ttls.get(key) ?? -1) : -2;
    }

    async get(key: string): Promise<string | null> {
        return this.strings.get(key) ?? null;
    }

    async set(key: string, value: string, mode?: 'EX', seconds?: number): Promise<unknown> {
        this.strings.set(key, value);
        if (mode === 'EX') this.ttls.set(key, seconds as number);
        else this.ttls.delete(key);
        return 'OK';
    }

    async del(...keys: string[]): Promise<number> {
        this.deleteCalls.push(keys.length);
        let removed = 0;
        for (const key of keys) {
            if (this.strings.delete(key) || this.sets.delete(key)) removed++;
            this.ttls.delete(key);
        }
        return removed;
    }

    async sadd(key: string, ...members: string[]): Promise<number> {
        const set = this.sets.get(key) ?? new Set<string>();
        members.forEach(member => set.add(member));
        this.sets.set(key, set);
        return members.length;
    }

    async smembers(key: string): Promise<string[]> {
        return [...(this.sets.get(key) ?? [])];
    }

    async ttl(key: string): Promise<number> {
        return this.ttlOf(key);
    }

    async expire(key: string, seconds: number): Promise<number> {
        this.ttls.set(key, seconds);
        return 1;
    }

    async persist(key: string): Promise<number> {
        return this.ttls.delete(key) ? 1 : 0;
    }

    /** The keys a SCAN walks are the ones there when it starts (cursor 0), as Redis promises for a full walk. */
    private walking: string[] = [];

    async scan(cursor: string, _match: 'MATCH', pattern: string): Promise<[string, string[]]> {
        if (cursor === '0') {
            const prefix = pattern.replace(/\*$/, '');
            this.walking = [...this.strings.keys(), ...this.sets.keys()].filter(key => key.startsWith(prefix));
        }
        const from = Number(cursor);
        const next = from + this.scanPage;
        return [next >= this.walking.length ? '0' : String(next), this.walking.slice(from, next)];
    }
}
