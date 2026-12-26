/** The counters of the quotas in memory, with the rule of QuotaRepository (never over the limit). */
export class MemoryCounters {
    counts = new Map<string, number>();
    async consume(userId: string, metric: string, period: string, amount: number, limit: number) {
        const key = `${userId}|${metric}|${period}`;
        const current = this.counts.get(key) ?? 0;
        if (current + amount > limit) return false;
        this.counts.set(key, current + amount);
        return true;
    }
    async release(userId: string, metric: string, period: string, amount: number) {
        const key = `${userId}|${metric}|${period}`;
        this.counts.set(key, Math.max(0, (this.counts.get(key) ?? 0) - amount));
    }
    async countOf(userId: string, metric: string, period: string) {
        return this.counts.get(`${userId}|${metric}|${period}`) ?? 0;
    }
}
