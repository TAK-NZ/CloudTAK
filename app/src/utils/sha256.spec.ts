import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Sha256, sha256Stream } from './sha256.ts';

const FILE = randomBytes(3 * 1024 * 1024 + 17);
let server: http.Server;
let base = '';

beforeAll(async () => {
    server = http.createServer((req, res) => {
        if (req.url === '/missing') {
            res.writeHead(404);
            res.end();
            return;
        }
        res.writeHead(200, { 'Content-Length': FILE.length });
        res.end(FILE);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
    server.close();
});

describe('Sha256', () => {
    it('matches node crypto for awkward lengths and chunk sizes', () => {
        for (const length of [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 128, 100000]) {
            const buffer = randomBytes(length);
            const want = createHash('sha256').update(buffer).digest('hex');
            for (const chunk of [1, 7, 64, 4096, length || 1]) {
                const hash = new Sha256();
                for (let i = 0; i < buffer.length; i += chunk) hash.update(buffer.subarray(i, i + chunk));
                expect(hash.digest()).toBe(want);
            }
        }
    });

    it('hashes a streamed file and reports the bytes read', async () => {
        const progress: Array<number> = [];
        const got = await sha256Stream(`${base}/pack`, (bytes) => progress.push(bytes));
        expect(got.hex).toBe(createHash('sha256').update(FILE).digest('hex'));
        expect(got.bytes).toBe(FILE.length);
        expect(progress.length).toBeGreaterThan(0);
        expect(progress[progress.length - 1]).toBe(FILE.length);
    });

    it('fails when the file cannot be read', async () => {
        await expect(sha256Stream(`${base}/missing`)).rejects.toThrow('Stream read failed (404)');
    });
});
