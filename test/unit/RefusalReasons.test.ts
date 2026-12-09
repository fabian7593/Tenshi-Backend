import fs from 'fs';
import path from 'path';
import { insufficientCreditsData, quotaExceededData, rateLimitedData, REASON_PROVIDER_RATE_LIMITED } from '@TenshiJS/errors/RefusalReasons';
import { reasonOfAIError } from '@TenshiJS/builtin/ai/utils/AIErrorRules';

/*
    2.1m.2: every 402 and every 429 of a quota or a rate limit carries a stable data.reason, so a screen
    decides what to show (buy credits, change plan, wait) without reading the text of the message.
    The answers themselves are checked where they are made (BillingBasics, Credits, AIModule,
    RateLimitMiddleware); here the data and a guard against a refusal without data.
*/

describe('the data of a refusal', () => {
    it('credits, quota and rate limit have their reason', () => {
        expect(insufficientCreditsData()).toEqual({ reason: 'insufficient_credits' });
        expect(insufficientCreditsData({ available: 0 })).toEqual({ reason: 'insufficient_credits', available: 0 });
        expect(rateLimitedData()).toEqual({ reason: 'rate_limited' });
        const resetsAt = new Date('2026-12-14T00:00:00.000Z');
        expect(quotaExceededData({ metric: 'exports_per_month', limit: 5, resetsAt })).toEqual({
            reason: 'quota_exceeded', metric: 'exports_per_month', limit: 5, resets_at: '2026-12-14T00:00:00.000Z',
        });
        expect(quotaExceededData({ metric: 'projects', limit: 0, resetsAt: null }).resets_at).toBeNull();
    });

    it('an AI provider code is its own reason, but the provider 429 is not the quota of the person', () => {
        expect(reasonOfAIError('rate_limited')).toBe(REASON_PROVIDER_RATE_LIMITED);
        expect(reasonOfAIError('insufficient_credits')).toBe('insufficient_credits');
        expect(reasonOfAIError('timeout')).toBe('timeout');
    });
});

describe('no 402 or 429 without data in tenshi/', () => {
    const TENSHI = path.resolve(__dirname, '../../tenshi');

    function sources(dir: string): string[] {
        return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) return entry.name === 'migrations' ? [] : sources(full);
            return entry.name.endsWith('.ts') ? [full] : [];
        });
    }

    it('dynamicError() (no data) is never called with PAYMENT_REQUIRED or TOO_MANY_REQUESTS', () => {
        const pattern = /\.dynamicError\(\s*(?:ConstStatusJson\.)?["']?(?:PAYMENT_REQUIRED|TOO_MANY_REQUESTS)\b/;
        const offenders = sources(TENSHI)
            .filter(file => pattern.test(fs.readFileSync(file, 'utf8')))
            .map(file => path.relative(TENSHI, file));
        expect(offenders).toEqual([]);
    });
});
