import { describe, expect, it } from 'vitest';
import type { DBUpload } from '../database.ts';
import {
    CHUNK_TARGET_SECONDS,
    FIRST_CHUNK_BYTES,
    MAX_CHUNK_BYTES,
    MIN_CHUNK_BYTES,
    RETRY_BASE_MS,
    RETRY_MAX_MS,
    LARGE_UPLOAD_BYTES,
    MAX_UPLOAD_BYTES,
    bytesText,
    describeUpload,
    durationText,
    estimateSeconds,
    isPendingUpload,
    nextChunkBytes,
    percentOf,
    retryDelayMs,
    smoothRate,
} from './upload-queue.ts';

const row = (over: Partial<DBUpload> = {}): DBUpload => ({
    id: 'u1', kind: 'attachment', name: 'a.jpg', size: 100_000, sha256: 'a'.repeat(64), mime: 'image/jpeg',
    state: 'waiting', offset: 0, attempts: 0, created: 1, updated: 1, ...over,
});

describe('nextChunkBytes', () => {
    it('starts small, before anything is known about the link', () => {
        expect(nextChunkBytes(undefined)).toBe(FIRST_CHUNK_BYTES);
        expect(nextChunkBytes(0)).toBe(FIRST_CHUNK_BYTES);
        expect(nextChunkBytes(Number.NaN)).toBe(FIRST_CHUNK_BYTES);
    });

    it('sizes a chunk to take about the target time', () => {
        expect(nextChunkBytes(10_000)).toBe(10_000 * CHUNK_TARGET_SECONDS);
    });

    it('stays between the smallest and the largest chunk', () => {
        expect(nextChunkBytes(100)).toBe(MIN_CHUNK_BYTES);
        expect(nextChunkBytes(50_000_000)).toBe(MAX_CHUNK_BYTES);
    });
});

describe('smoothRate', () => {
    it('takes the first measurement as it is', () => {
        expect(smoothRate(undefined, 10_000, 1000)).toBe(10_000);
    });

    it('moves towards a new measurement without jumping to it', () => {
        const next = smoothRate(10_000, 40_000, 1000);
        expect(next).toBeGreaterThan(10_000);
        expect(next).toBeLessThan(40_000);
    });

    it('does not divide by zero for an instant answer', () => {
        expect(Number.isFinite(smoothRate(undefined, 1000, 0))).toBe(true);
    });
});

describe('retryDelayMs', () => {
    it('doubles with each failure in a row up to five minutes', () => {
        expect(retryDelayMs(0)).toBe(RETRY_BASE_MS);
        expect(retryDelayMs(1)).toBe(RETRY_BASE_MS);
        expect(retryDelayMs(2)).toBe(RETRY_BASE_MS * 2);
        expect(retryDelayMs(3)).toBe(RETRY_BASE_MS * 4);
        expect(retryDelayMs(20)).toBe(RETRY_MAX_MS);
    });
});

describe('estimateSeconds and durationText', () => {
    it('divides the size by the speed, and says nothing when the speed is not known', () => {
        expect(estimateSeconds(18_000_000, 3750)).toBe(4800);
        expect(estimateSeconds(1000, undefined)).toBeUndefined();
        expect(estimateSeconds(1000, 0)).toBeUndefined();
        expect(estimateSeconds(1000, Number.NaN)).toBeUndefined();
    });

    it('reads a time as a person does', () => {
        expect(durationText(20)).toBe('under a minute');
        expect(durationText(300)).toBe('about 5 minutes');
        expect(durationText(4800)).toBe('about 80 minutes');
        expect(durationText(7200)).toBe('about 2 hours');
        expect(durationText(9000)).toBe('about 2.5 hours');
    });

    it('limits what is sent to what the server takes, and asks first about anything over a megabyte', () => {
        expect(MAX_UPLOAD_BYTES).toBe(100_000_000);
        expect(LARGE_UPLOAD_BYTES).toBe(1_000_000);
    });
});

describe('what the person is told', () => {
    const fmt = () => '17:58';

    it('counts what is not sent yet', () => {
        expect(['waiting', 'sending', 'held'].every((state) => isPendingUpload({ state } as DBUpload))).toBe(true);
        expect(['sent', 'failed'].some((state) => isPendingUpload({ state } as DBUpload))).toBe(false);
    });

    it('reads bytes as a person does', () => {
        expect(bytesText(512)).toBe('512 B');
        expect(bytesText(100_000)).toBe('100 KB');
        expect(bytesText(1_500_000)).toBe('1.5 MB');
        expect(bytesText(18_000_000)).toBe('18 MB');
        expect(bytesText(2_400_000_000)).toBe('2.4 GB');
    });

    it('gives the percentage of the file the server has', () => {
        expect(percentOf(row({ offset: 62_000 }))).toBe(62);
        expect(percentOf(row({ offset: 0 }))).toBe(0);
        expect(percentOf(row({ size: 0 }))).toBe(0);
        expect(percentOf(row({ offset: 200_000 }))).toBe(100);
    });

    it('describes each state', () => {
        expect(describeUpload(row({ state: 'sending', offset: 62_000 }), fmt))
            .toEqual({ text: 'Sending, 62% (62 KB of 100 KB)', tone: 'send' });
        expect(describeUpload(row({ state: 'sent', sent: 5 }), fmt)).toEqual({ text: 'Sent 17:58', tone: 'done' });
        expect(describeUpload(row({ state: 'failed', error: 'Files can be at most 100 MB' }), fmt))
            .toEqual({ text: 'Refused: Files can be at most 100 MB', tone: 'fail' });
        expect(describeUpload(row({ state: 'held', held: 'wifi', size: 18_000_000 }), fmt))
            .toEqual({ text: 'Waiting for Wi-Fi · 18 MB', tone: 'wait' });
        expect(describeUpload(row({ state: 'waiting' }), fmt)).toEqual({ text: 'Waiting to send', tone: 'wait' });
        expect(describeUpload(row({ state: 'waiting', attempts: 3 }), fmt).text).toBe('Waiting for a connection · tried 3 times');
        expect(describeUpload(row({ state: 'waiting', attempts: 1 }), fmt).text).toBe('Waiting for a connection · tried 1 time');
    });
});
