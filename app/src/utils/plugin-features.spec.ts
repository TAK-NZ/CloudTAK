import { describe, expect, it } from 'vitest';
import { mergeFeatures } from './plugin-features.ts';
import type { DBFeature, DBSubscriptionFeature } from '../database.ts';
const row = (over: Partial<DBSubscriptionFeature> = {}): DBSubscriptionFeature => ({
    id: 'a', path: '/', mission: 'guid-1', properties: { time: '2026-01-01T00:00:00Z' }, geometry: { type: 'Point', coordinates: [0, 0] },
    synced: true, deleted: false, attempts: 0, ...over,
} as DBSubscriptionFeature);
describe('mergeFeatures', () => {
    it('tells a Data Sync copy which Data Sync it comes from', () => {
        expect(mergeFeatures([], [row()])[0].mission).toBe('guid-1');
    });
    it('has no Data Sync on a feature received live', () => {
        const live = { id: 'b', path: '/', properties: {}, geometry: { type: 'Point', coordinates: [0, 0] } } as unknown as DBFeature;
        expect(mergeFeatures([live], [])[0].mission).toBeUndefined();
    });
});
