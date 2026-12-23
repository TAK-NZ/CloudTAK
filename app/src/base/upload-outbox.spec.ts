import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';

// The server of the queue: it keeps what it was sent and can be told to misbehave
type Call = { method: string, path: string, offset?: number, bytes?: number, headers?: Record<string, string> };
const remote = vi.hoisted(() => ({
    calls: [] as Array<{ method: string, path: string, offset?: number, bytes?: number, headers?: Record<string, string> }>,
    sessions: new Map<string, { size: number, chunks: Array<Uint8Array>, done: boolean }>(),
    /** Called with each request; return a response to override the answer */
    script: undefined as undefined | ((call: { method: string, path: string, offset?: number, bytes?: number, headers?: Record<string, string> }) => { status: number, error?: { message: string }, data?: unknown } | undefined),
    created: [] as Array<Record<string, unknown>>,
}));

function have(id: string): number {
    return remote.sessions.get(id)?.chunks.reduce((sum, chunk) => sum + chunk.length, 0) ?? 0;
}

function state(id: string) {
    const session = remote.sessions.get(id)!;
    return { id, size: session.size, offset: have(id), chunk: 65536, done: session.done, result: session.done ? { hash: 'x' } : undefined };
}

function answer(call: Call, run: () => { status: number, data?: unknown, error?: { message: string } }) {
    remote.calls.push(call);
    const scripted = remote.script?.(call);
    if (scripted?.status === 0) throw new TypeError('Failed to fetch');
    const out = scripted ?? run();
    return { data: out.status < 400 ? out.data : undefined, error: out.status >= 400 ? (out.error ?? { message: `status ${out.status}` }) : undefined, response: { status: out.status } };
}

const api = {
    POST: async (path: string, opts: { body?: Record<string, unknown>, params?: { path: Record<string, string> }, headers?: Record<string, string> }) => {
        if (path === '/api/upload') {
            const id = `s-${opts.body!.sha256}`;
            return answer({ method: 'POST', path, headers: opts.headers }, () => {
                remote.created.push(opts.body!);
                if (!remote.sessions.has(id)) remote.sessions.set(id, { size: Number(opts.body!.size), chunks: [], done: false });
                return { status: 200, data: state(id) };
            });
        }
        const id = opts.params!.path[':upload'];
        return answer({ method: 'POST', path, headers: opts.headers }, () => {
            const session = remote.sessions.get(id)!;
            session.done = true;
            return { status: 200, data: state(id) };
        });
    },
    PATCH: async (_path: string, opts: { params: { path: Record<string, string> }, headers: Record<string, string>, body: Uint8Array }) => {
        const id = opts.params.path[':upload'];
        const offset = Number(opts.headers['Upload-Offset']);
        return answer({ method: 'PATCH', path: id, offset, bytes: opts.body.length, headers: opts.headers }, () => {
            const session = remote.sessions.get(id);
            if (!session) return { status: 404 };
            if (offset !== have(id)) return { status: 409 };
            session.chunks.push(new Uint8Array(opts.body));
            if (have(id) >= session.size) session.done = true;
            return { status: 200, data: state(id) };
        });
    },
    GET: async (_path: string, opts: { params: { path: Record<string, string> } }) => {
        const id = opts.params.path[':upload'];
        return answer({ method: 'GET', path: id }, () => remote.sessions.has(id) ? { status: 200, data: state(id) } : { status: 404 });
    },
    DELETE: async (_path: string, opts: { params: { path: Record<string, string> } }) => {
        const id = opts.params.path[':upload'];
        return answer({ method: 'DELETE', path: id }, () => {
            remote.sessions.delete(id);
            return { status: 200, data: { status: 200, message: 'ok' } };
        });
    },
};

vi.mock('../std.ts', () => ({ getServer: async () => api }));

import { db } from '../database.ts';
import UploadOutbox from './upload-outbox.ts';
import { UPLOAD_BLOCK_BYTES, FIRST_CHUNK_BYTES, UPLOAD_RATE_KEY } from '../utils/upload-queue.ts';

const photo = (bytes = 100_000) => {
    const data = new Uint8Array(bytes).map((_, i) => (i * 7 + 3) % 251);
    return new File([data], 'QuickPic-1.jpg', { type: 'image/jpeg' });
};

async function sha(file: Blob): Promise<string> {
    const digest = await webcrypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

beforeEach(async () => {
    remote.calls.length = 0;
    remote.sessions.clear();
    remote.created.length = 0;
    remote.script = undefined;
    UploadOutbox.rate = undefined;
    await Promise.all([db.upload.clear(), db.upload_block.clear(), db.kv.clear()]);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
    UploadOutbox.cancelRetry();
    vi.restoreAllMocks();
});

describe('UploadOutbox.enqueue', () => {
    it('keeps the bytes in blocks and hashes them as the server will', async () => {
        const file = photo(600_000);
        const row = await UploadOutbox.enqueue(file, { kind: 'attachment', name: file.name, feature: 'f1' });
        expect(row.sha256).toBe(await sha(file));
        expect(row.state).toBe('waiting');
        expect(row.size).toBe(600_000);
        expect(row.mime).toBe('image/jpeg');
        expect(await db.upload_block.where('[id+seq]').between([row.id, 0], [row.id, Infinity]).count()).toBe(Math.ceil(600_000 / UPLOAD_BLOCK_BYTES));
        const back = await UploadOutbox.read(row.id, 250_000, 20_000);
        expect(Array.from(back)).toEqual(Array.from(new Uint8Array(await file.slice(250_000, 270_000).arrayBuffer())));
    });

    it('does not queue the same photo for the same place twice', async () => {
        const first = await UploadOutbox.enqueue(photo(), { kind: 'attachment', name: 'a.jpg' });
        const second = await UploadOutbox.enqueue(photo(), { kind: 'attachment', name: 'a.jpg' });
        expect(second.id).toBe(first.id);
        expect(await db.upload.count()).toBe(1);
        expect(await db.upload_block.count()).toBe(1);
    });

    it('treats a Data Sync as another place', async () => {
        const first = await UploadOutbox.enqueue(photo(), { kind: 'attachment', name: 'a.jpg' });
        const second = await UploadOutbox.enqueue(photo(), { kind: 'attachment', name: 'a.jpg', mission: 'guid-1' });
        expect(second.id).not.toBe(first.id);
    });
});

describe('UploadOutbox.push', () => {
    it('sends the file in chunks from byte 0, then forgets the bytes', async () => {
        const file = photo(100_000);
        const row = await UploadOutbox.enqueue(file, { kind: 'attachment', name: file.name, mission: 'guid-1' });
        expect(await UploadOutbox.push()).toBe(true);

        const sent = await db.upload.get(row.id);
        expect(sent?.state).toBe('sent');
        expect(sent?.offset).toBe(100_000);
        expect(sent?.sent).toBeGreaterThan(0);
        expect(await db.upload_block.count()).toBe(0);

        const patches = remote.calls.filter((call) => call.method === 'PATCH');
        expect(patches[0].offset).toBe(0);
        expect(patches[0].bytes).toBe(FIRST_CHUNK_BYTES);
        expect(patches.reduce((sum, call) => sum + (call.bytes ?? 0), 0)).toBe(100_000);
        expect(remote.created[0]).toMatchObject({ kind: 'attachment', size: 100_000, sha256: row.sha256, mission: 'guid-1', name: file.name });

        // What the server was given is the file
        const got = Buffer.concat(remote.sessions.get(`s-${row.sha256}`)!.chunks);
        expect(got.equals(Buffer.from(await file.arrayBuffer()))).toBe(true);
    });

    it('sends larger chunks once the link has shown it is fast', async () => {
        const file = photo(600_000);
        await UploadOutbox.enqueue(file, { kind: 'attachment', name: file.name });
        await UploadOutbox.push();
        const sizes = remote.calls.filter((call) => call.method === 'PATCH').map((call) => call.bytes!);
        expect(sizes[0]).toBe(FIRST_CHUNK_BYTES);
        expect(Math.max(...sizes)).toBeGreaterThan(FIRST_CHUNK_BYTES);
    });

    it('carries on from the last chunk the server has after the link drops', async () => {
        const file = photo(100_000);
        const row = await UploadOutbox.enqueue(file, { kind: 'attachment', name: file.name });
        let patches = 0;
        remote.script = (call) => (call.method === 'PATCH' && ++patches === 2 ? { status: 0 } : undefined);

        expect(await UploadOutbox.push()).toBe(false);
        const waiting = await db.upload.get(row.id);
        expect(waiting?.state).toBe('waiting');
        expect(waiting?.attempts).toBe(1);
        expect(waiting?.offset).toBe(FIRST_CHUNK_BYTES);

        remote.script = undefined;
        remote.calls.length = 0;
        expect(await UploadOutbox.resume()).toBe(true);
        const after = remote.calls.filter((call) => call.method === 'PATCH');
        expect(after[0].offset).toBe(FIRST_CHUNK_BYTES);
        expect((await db.upload.get(row.id))?.state).toBe('sent');
        expect((await db.upload.get(row.id))?.attempts).toBe(0);
    });

    it('asks the server where it is when its answer is 409, and carries on from there', async () => {
        const file = photo(100_000);
        const row = await UploadOutbox.enqueue(file, { kind: 'attachment', name: file.name });
        // The server already has the first chunk, as when the answer to it was lost
        let first = true;
        remote.script = (call) => {
            if (call.method === 'PATCH' && first) {
                first = false;
                const session = remote.sessions.get(`s-${row.sha256}`)!;
                session.chunks.push(patternBytes(0, FIRST_CHUNK_BYTES));
                return { status: 409 };
            }
            return undefined;
        };
        expect(await UploadOutbox.push()).toBe(true);
        expect((await db.upload.get(row.id))?.state).toBe('sent');
        const got = Buffer.concat(remote.sessions.get(`s-${row.sha256}`)!.chunks);
        expect(got.length).toBe(100_000);
    });

    it('leaves an upload the server refuses in the list with the reason, and goes on to the next', async () => {
        const big = photo(40_000);
        const small = new File([new Uint8Array(1000).fill(9)], 'b.jpg', { type: 'image/jpeg' });
        const refused = await UploadOutbox.enqueue(big, { kind: 'attachment', name: 'big.jpg' });
        const fine = await UploadOutbox.enqueue(small, { kind: 'attachment', name: 'b.jpg' });
        // The queue goes in the order they were added, whatever the clock says
        await db.upload.update(refused.id, { created: 1 });
        await db.upload.update(fine.id, { created: 2 });
        let starts = 0;
        remote.script = (call) => (call.method === 'POST' && call.path === '/api/upload' && ++starts === 1
            ? { status: 413, error: { message: 'Files can be at most 1 MB' } }
            : undefined);

        expect(await UploadOutbox.push()).toBe(true);
        const row = await db.upload.get(refused.id);
        expect(row?.state).toBe('failed');
        expect(row?.error).toBe('Files can be at most 1 MB');
        expect((await db.upload.get(fine.id))?.state).toBe('sent');

        // Retry puts it back in the queue
        remote.script = undefined;
        await UploadOutbox.retry(refused.id);
        await UploadOutbox.push();
        expect((await db.upload.get(refused.id))?.state).toBe('sent');
    });

    it('starts again from byte 0 when the server has lost the session', async () => {
        const file = photo(100_000);
        const row = await UploadOutbox.enqueue(file, { kind: 'attachment', name: file.name });
        let lost = false;
        remote.script = (call) => {
            if (call.method === 'PATCH' && call.offset === FIRST_CHUNK_BYTES && !lost) {
                lost = true;
                remote.sessions.clear();
                return { status: 404 };
            }
            return undefined;
        };
        expect(await UploadOutbox.push()).toBe(true);
        expect((await db.upload.get(row.id))?.state).toBe('sent');
        const got = Buffer.concat(remote.sessions.get(`s-${row.sha256}`)!.chunks);
        expect(got.equals(Buffer.from(await file.arrayBuffer()))).toBe(true);
    });

    it('runs the last step again when every byte is in but the server did not finish', async () => {
        const file = photo(1000);
        const row = await UploadOutbox.enqueue(file, { kind: 'mission-file', name: 'plan.pdf', mission: 'guid-1' });
        // Every byte is on the server, nothing was delivered
        remote.sessions.set(`s-${row.sha256}`, { size: 1000, chunks: [new Uint8Array(1000)], done: false });
        expect(await UploadOutbox.push()).toBe(true);
        expect(remote.calls.some((call) => call.method === 'POST' && call.path.endsWith('/finish'))).toBe(true);
        expect(remote.calls.some((call) => call.method === 'PATCH')).toBe(false);
        expect((await db.upload.get(row.id))?.state).toBe('sent');
    });

    it('sends the Data Sync token with every request for a file that goes into one', async () => {
        const file = photo(60_000);
        await UploadOutbox.enqueue(file, { kind: 'mission-file', name: 'plan.pdf', mission: 'guid-1', missionToken: 'token-1' });
        await UploadOutbox.push();
        const sent = remote.calls.filter((call) => call.method === 'POST' || call.method === 'PATCH');
        expect(sent.length).toBeGreaterThanOrEqual(2);
        expect(sent.every((call) => call.headers?.MissionAuthorization === 'token-1')).toBe(true);
        expect(remote.calls.find((call) => call.method === 'PATCH')?.headers?.['Upload-Offset']).toBe('0');
    });

    it('sends no token for a file that is not for a Data Sync', async () => {
        await UploadOutbox.enqueue(photo(1000), { kind: 'attachment', name: 'a.jpg' });
        await UploadOutbox.push();
        expect(remote.calls.every((call) => !call.headers?.MissionAuthorization)).toBe(true);
    });

    it('keeps the speed it measured where the screens can read it', async () => {
        await UploadOutbox.enqueue(photo(100_000), { kind: 'attachment', name: 'a.jpg' });
        await UploadOutbox.push();
        await vi.waitFor(async () => expect(Number((await db.kv.get(UPLOAD_RATE_KEY))?.value)).toBeGreaterThan(0));
    });

    it('does not send a file that waits for Wi-Fi, and sends it once it is let go', async () => {
        const row = await UploadOutbox.enqueue(photo(1000), { kind: 'mission-file', name: 'plan.pdf', mission: 'guid-1', hold: 'wifi' });
        expect(row.state).toBe('held');
        expect(row.held).toBe('wifi');
        expect(await UploadOutbox.push()).toBe(true);
        expect(remote.calls).toHaveLength(0);

        await db.upload.update(row.id, { state: 'waiting', held: undefined });
        await UploadOutbox.push();
        expect((await db.upload.get(row.id))?.state).toBe('sent');
    });

    it('sends nothing for an upload that was removed or is held', async () => {
        const file = photo(1000);
        const row = await UploadOutbox.enqueue(file, { kind: 'attachment', name: 'a.jpg' });
        await db.upload.update(row.id, { state: 'held', held: 'wifi' });
        expect(await UploadOutbox.push()).toBe(true);
        expect(remote.calls).toHaveLength(0);
    });
});

describe('UploadOutbox.remove and load', () => {
    it('takes the row and its bytes off the device and tells the server', async () => {
        const row = await UploadOutbox.enqueue(photo(), { kind: 'attachment', name: 'a.jpg' });
        await db.upload.update(row.id, { session: 's-1' });
        await UploadOutbox.remove(row.id);
        expect(await db.upload.count()).toBe(0);
        expect(await db.upload_block.count()).toBe(0);
        expect(remote.calls.some((call) => call.method === 'DELETE' && call.path === 's-1')).toBe(true);
    });

    it('puts a send that was under way back in the queue, and drops bytes nobody owns', async () => {
        const row = await UploadOutbox.enqueue(photo(), { kind: 'attachment', name: 'a.jpg' });
        await db.upload.update(row.id, { state: 'sending' });
        await db.upload_block.put({ id: 'nobody', seq: 0, bytes: new ArrayBuffer(8) });
        await UploadOutbox.load();
        expect((await db.upload.get(row.id))?.state).toBe('waiting');
        expect(await db.upload_block.where('id').equals('nobody').count()).toBe(0);
        expect(await db.upload_block.where('id').equals(row.id).count()).toBe(1);
    });

    it('forgets what was sent a day ago', async () => {
        const row = await UploadOutbox.enqueue(photo(), { kind: 'attachment', name: 'a.jpg' });
        await db.upload.update(row.id, { state: 'sent', sent: Date.now() - 25 * 3600 * 1000 });
        const recent = await UploadOutbox.enqueue(new File([new Uint8Array(10)], 'b.jpg', { type: 'image/jpeg' }), { kind: 'attachment', name: 'b.jpg' });
        await db.upload.update(recent.id, { state: 'sent', sent: Date.now() - 3600 * 1000 });
        await UploadOutbox.load();
        expect(await db.upload.get(row.id)).toBeUndefined();
        expect(await db.upload.get(recent.id)).toBeDefined();
    });
});

/** The bytes `photo()` makes, from byte `from`, for the part of a file a script says the server already has */
function patternBytes(from: number, length: number): Uint8Array {
    return new Uint8Array(length).map((_, i) => ((from + i) * 7 + 3) % 251);
}
