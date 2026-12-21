import { describe, it, expect, vi } from 'vitest';

const sha = vi.hoisted(() => ({
    sha256Stream: vi.fn(),
    sha256Ranged: vi.fn(),
}));
vi.mock('../utils/sha256.ts', () => sha);

import { runHash } from './sha256.ts';
import type { HashReply } from './sha256.ts';

describe('the hashing worker', () => {
    it('streams one GET and reports done', async () => {
        sha.sha256Stream.mockResolvedValue({ hex: 'abc', bytes: 4 });
        const replies: Array<HashReply> = [];
        await runHash({ url: 'u', size: 4, ranged: false }, (reply) => replies.push(reply));
        expect(replies).toEqual([{ type: 'done', hex: 'abc' }]);
        expect(sha.sha256Ranged).not.toHaveBeenCalled();
    });

    it('reads ranges when asked', async () => {
        sha.sha256Ranged.mockResolvedValue({ hex: 'def', bytes: 4 });
        const replies: Array<HashReply> = [];
        await runHash({ url: 'u', size: 4, ranged: true }, (reply) => replies.push(reply));
        expect(replies).toEqual([{ type: 'done', hex: 'def' }]);
        expect(sha.sha256Ranged).toHaveBeenCalledWith('u', 4, expect.any(Function));
    });

    it('reports progress no more than a few times a second', async () => {
        sha.sha256Stream.mockImplementation(async (_url: string, onProgress: (bytes: number) => void) => {
            for (let i = 1; i <= 1000; i++) onProgress(i);
            return { hex: 'abc', bytes: 1000 };
        });
        const replies: Array<HashReply> = [];
        await runHash({ url: 'u', size: 1000, ranged: false }, (reply) => replies.push(reply));
        expect(replies.filter((r) => r.type === 'progress').length).toBeLessThanOrEqual(2);
        expect(replies.at(-1)).toEqual({ type: 'done', hex: 'abc' });
    });

    it('reports a failure instead of throwing', async () => {
        sha.sha256Stream.mockRejectedValue(new Error('Stream read failed (500)'));
        const replies: Array<HashReply> = [];
        await runHash({ url: 'u', size: 4, ranged: false }, (reply) => replies.push(reply));
        expect(replies).toEqual([{ type: 'error', message: 'Stream read failed (500)' }]);
    });
});
