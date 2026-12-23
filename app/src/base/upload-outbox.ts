/**
 * Outbox for photos and files (TAK-NZ/CloudTAK#355).
 *
 * A photo is written to the device first, with its SHA-256, so the marker can be on the map at once with the hash as its
 * attachment. The bytes are sent afterwards in the background, in chunks sized to how fast the link is, and carry on from
 * the last chunk the server confirmed after the link drops. A row stays until the server has the whole file.
 *
 * Same shape as FeatureOutbox: one pass at a time, a retry timer that backs off, and a rejected upload (the server will
 * not take it, whatever is tried) is left in the list with the reason instead of being retried for ever.
 */
import { db, withDbRetry } from '../database.ts';
import type { DBUpload, DBUploadBlock } from '../database.ts';
import { getServer } from '../std.ts';
import { Sha256 } from '../utils/sha256.ts';
import Subscription from './subscription.ts';
import {
    SENT_KEEP_MS,
    UPLOAD_RATE_KEY,
    UPLOAD_BLOCK_BYTES,
    isPendingUpload,
    nextChunkBytes,
    retryDelayMs,
    smoothRate,
} from '../utils/upload-queue.ts';
import type { paths } from '@cloudtak/api-types';

/** A chunk, or the last step on the server, may take a while on a slow link */
export const UPLOAD_REQUEST_TIMEOUT_MS = 120_000;

type Session = paths['/api/upload']['post']['responses']['200']['content']['application/json'];

/** The server refused the upload and will keep refusing it */
export class UploadRejectedError extends Error {
    status: number;
    constructor(message: string, status: number) {
        super(message);
        this.status = status;
    }
}

const RETRYABLE_STATUS = new Set([401, 408, 409, 425, 429]);

function requestError(message: string, status?: number): Error {
    if (status !== undefined && status >= 400 && status < 500 && !RETRYABLE_STATUS.has(status)) {
        return new UploadRejectedError(message, status);
    }
    return new Error(message);
}

/** The session is gone from the server (it expired), so the upload starts again from byte 0 */
class SessionLostError extends Error {}

let running: { promise: Promise<boolean>, again: boolean } | undefined;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let failures = 0;
let uploadServer: ReturnType<typeof getServer> | undefined;

function server() {
    uploadServer ??= getServer(UPLOAD_REQUEST_TIMEOUT_MS);
    return uploadServer;
}

export interface UploadSource {
    kind: DBUpload['kind'];
    name: string;
    mime?: string;
    mission?: string;
    missionToken?: string;
    feature?: string;
    /** Do not send yet: the screens release it when the link allows */
    hold?: 'wifi';
}

export default class UploadOutbox {
    /** How fast the last chunks went, in bytes per second. Chunk sizes follow it */
    static rate: number | undefined;
    /** Called when something was sent or refused, so the rest of the app can react */
    static onChange: ((row: DBUpload) => void) | undefined;

    /**
     * Put a file on the queue: write its bytes to the device in blocks, hash it, and add the row. The hash is the same
     * one the server arrives at, so a marker can carry it before the upload starts
     */
    static async enqueue(file: Blob, source: UploadSource): Promise<DBUpload> {
        const id = crypto.randomUUID();
        const sha = new Sha256();
        let seq = 0;
        try {
            for (let at = 0; at < file.size; at += UPLOAD_BLOCK_BYTES, seq++) {
                const bytes = await file.slice(at, at + UPLOAD_BLOCK_BYTES).arrayBuffer();
                sha.update(new Uint8Array(bytes));
                await withDbRetry(() => db.upload_block.put({ id, seq, bytes }));
            }
            const sha256 = sha.digest();

            // The same file for the same place is already on its way
            const same = await db.upload.where('sha256').equals(sha256).filter((row) =>
                row.kind === source.kind && row.mission === source.mission && row.state !== 'failed'
            ).first();
            if (same) {
                await UploadOutbox.dropBlocks(id);
                return same;
            }

            const now = Date.now();
            const row: DBUpload = {
                id,
                kind: source.kind,
                name: source.name,
                size: file.size,
                sha256,
                mime: source.mime || file.type || 'application/octet-stream',
                mission: source.mission,
                missionToken: source.missionToken,
                feature: source.feature,
                state: source.hold ? 'held' : 'waiting',
                held: source.hold,
                offset: 0,
                attempts: 0,
                created: now,
                updated: now,
            };
            await withDbRetry(() => db.upload.put(row));
            return row;
        } catch (err) {
            await UploadOutbox.dropBlocks(id).catch(() => undefined);
            throw err;
        }
    }

    /** What an interrupted run left: a send that was under way starts again from the server's answer, stray blocks go */
    static async load(): Promise<void> {
        await withDbRetry(() => db.upload.where('state').equals('sending').modify({ state: 'waiting' }));
        const ids = new Set((await db.upload.toCollection().primaryKeys()) as string[]);
        const strays = (await db.upload_block.toCollection().primaryKeys()).filter(([id]) => !ids.has(id));
        if (strays.length) await withDbRetry(() => db.upload_block.bulkDelete(strays));
        const cutoff = Date.now() - SENT_KEEP_MS;
        await withDbRetry(() => db.upload.where('state').equals('sent').filter((row) => (row.sent ?? 0) < cutoff).delete());
    }

    static async dropBlocks(id: string): Promise<void> {
        await withDbRetry(() => db.upload_block.where('[id+seq]').between([id, 0], [id, Infinity]).delete());
    }

    /** Take a row off the queue and ask the server to forget what it has of it */
    static async remove(id: string): Promise<void> {
        const row = await db.upload.get(id);
        await withDbRetry(() => db.upload.delete(id));
        await UploadOutbox.dropBlocks(id);
        if (row?.session && row.state !== 'sent') {
            try {
                await (await server()).DELETE('/api/upload/{:upload}', { params: { path: { ':upload': row.session } } });
            } catch {
                // The server expires it
            }
        }
    }

    /** Try a refused or waiting upload again now */
    static async retry(id: string): Promise<void> {
        await withDbRetry(() => db.upload.update(id, { state: 'waiting', error: undefined, updated: Date.now() }));
        void UploadOutbox.push();
    }

    /** The bytes `start` to `start + length` of a stored file */
    static async read(id: string, start: number, length: number): Promise<Uint8Array> {
        const first = Math.floor(start / UPLOAD_BLOCK_BYTES);
        const last = Math.floor((start + length - 1) / UPLOAD_BLOCK_BYTES);
        const blocks = await db.upload_block.where('[id+seq]').between([id, first], [id, last], true, true).toArray();
        const out = new Uint8Array(length);
        let written = 0;
        for (const block of blocks as Array<DBUploadBlock>) {
            const at = block.seq * UPLOAD_BLOCK_BYTES;
            const from = Math.max(start, at) - at;
            const bytes = new Uint8Array(block.bytes);
            const take = Math.min(bytes.length - from, length - written);
            out.set(bytes.subarray(from, from + take), written);
            written += take;
        }
        if (written !== length) throw new Error('The photo on this device is incomplete');
        return out;
    }

    /** The whole stored file, to show it before it is sent */
    static async blob(row: Pick<DBUpload, 'id' | 'size' | 'mime'>): Promise<Blob> {
        const parts: Array<ArrayBuffer> = [];
        const blocks = await db.upload_block.where('[id+seq]').between([row.id, 0], [row.id, Infinity]).toArray();
        for (const block of blocks) parts.push(block.bytes);
        return new Blob(parts, { type: row.mime });
    }

    /**
     * Send everything that is waiting. One pass at a time; a call during a pass asks for another one when it ends.
     *
     * @returns true if nothing is left that failed for want of a connection
     */
    static async push(): Promise<boolean> {
        if (running) {
            running.again = true;
            return running.promise;
        }
        const state = { again: false, promise: Promise.resolve(true) };
        state.promise = (async () => {
            try {
                let ok = true;
                do {
                    state.again = false;
                    ok = await UploadOutbox.flush();
                } while (ok && state.again);
                if (ok) {
                    failures = 0;
                } else {
                    failures++;
                    UploadOutbox.scheduleRetry();
                }
                return ok;
            } catch (err) {
                console.error('UploadOutbox: push failed', err);
                failures++;
                UploadOutbox.scheduleRetry();
                return false;
            } finally {
                running = undefined;
            }
        })();
        running = state;
        return state.promise;
    }

    static cancelRetry(): void {
        if (retryTimer === undefined) return;
        clearTimeout(retryTimer);
        retryTimer = undefined;
    }

    /** The network came back: try now, and forget how many times it failed */
    static async resume(): Promise<boolean> {
        failures = 0;
        UploadOutbox.cancelRetry();
        return UploadOutbox.push();
    }

    private static scheduleRetry(): void {
        if (retryTimer !== undefined) return;
        retryTimer = setTimeout(() => {
            retryTimer = undefined;
            void UploadOutbox.push();
        }, retryDelayMs(failures));
    }

    private static async flush(): Promise<boolean> {
        const rows = (await db.upload.where('state').anyOf('waiting', 'sending').sortBy('created')) as Array<DBUpload>;
        let ok = true;
        for (const row of rows) {
            try {
                await UploadOutbox.send(row);
            } catch (err) {
                if (err instanceof UploadRejectedError) {
                    await UploadOutbox.rejected(row, err);
                    continue;
                }
                ok = false;
                await UploadOutbox.failed(row, err);
                // A connection that is down is down for the rest of the queue too
                break;
            }
        }
        return ok;
    }

    private static async update(id: string, changes: Partial<DBUpload>): Promise<DBUpload | undefined> {
        return await withDbRetry(() => db.transaction('rw', db.upload, async () => {
            const current = await db.upload.get(id);
            // Removed meanwhile
            if (!current) return undefined;
            await db.upload.update(id, { ...changes, updated: Date.now() });
            return { ...current, ...changes };
        }));
    }

    private static async send(row: DBUpload, restarts = 0): Promise<void> {
        const api = await server();
        // The Data Sync's token, so the server acts on it the way it does for a request made from the Data Sync's own screen
        const headers = Subscription.headers(row.missionToken);
        let session: Session;
        const started = await api.POST('/api/upload', {
            headers,
            body: {
                kind: row.kind,
                name: row.name,
                size: row.size,
                sha256: row.sha256,
                mime: row.mime,
                mission: row.mission,
                chunk: nextChunkBytes(UploadOutbox.rate),
            },
        });
        if (started.error || !started.data) throw requestError(started.error?.message ?? 'The server did not answer', started.response?.status);
        session = started.data;
        await UploadOutbox.update(row.id, { state: 'sending', session: session.id, offset: session.offset, error: undefined });

        try {
            while (!session.done) {
                // Every byte is in but the last step did not finish
                if (session.offset >= row.size) {
                    const finished = await api.POST('/api/upload/{:upload}/finish', { headers, params: { path: { ':upload': session.id } } });
                    if (finished.error || !finished.data) throw requestError(finished.error?.message ?? 'The server did not answer', finished.response?.status);
                    session = finished.data;
                    continue;
                }

                const length = Math.min(nextChunkBytes(UploadOutbox.rate), row.size - session.offset);
                const bytes = await UploadOutbox.read(row.id, session.offset, length);
                const began = performance.now();
                const sent = await api.PATCH('/api/upload/{:upload}', {
                    params: { path: { ':upload': session.id } },
                    headers: { ...headers, 'Content-Type': 'application/octet-stream', 'Upload-Offset': String(session.offset) },
                    body: bytes as never,
                    bodySerializer: (body: unknown) => body as BodyInit,
                });

                if (sent.response?.status === 404) throw new SessionLostError();
                if (sent.response?.status === 409) {
                    // Not where it was thought to be: ask, and carry on from there
                    const where = await api.GET('/api/upload/{:upload}', { params: { path: { ':upload': session.id } } });
                    if (where.response?.status === 404) throw new SessionLostError();
                    if (where.error || !where.data) throw requestError(where.error?.message ?? 'The server did not answer', where.response?.status);
                    session = where.data;
                    await UploadOutbox.update(row.id, { offset: session.offset });
                    continue;
                }
                if (sent.error || !sent.data) throw requestError(sent.error?.message ?? 'The server did not answer', sent.response?.status);

                UploadOutbox.rate = smoothRate(UploadOutbox.rate, bytes.length, performance.now() - began);
                // The screens that estimate a time read it from here
                void db.kv.put({ key: UPLOAD_RATE_KEY, value: String(Math.round(UploadOutbox.rate)) }).catch(() => undefined);
                session = sent.data;
                await UploadOutbox.update(row.id, { offset: session.offset });
            }
        } catch (err) {
            if (err instanceof SessionLostError && restarts < 2) {
                await UploadOutbox.update(row.id, { session: undefined, offset: 0 });
                return UploadOutbox.send({ ...row, session: undefined, offset: 0 }, restarts + 1);
            }
            throw err;
        }

        const done = await UploadOutbox.update(row.id, { state: 'sent', offset: row.size, sent: Date.now(), attempts: 0, error: undefined });
        await UploadOutbox.dropBlocks(row.id);
        if (done) UploadOutbox.onChange?.(done as DBUpload);
    }

    /** The server will not take it. It stays in the list with the reason, until the person removes it or tries again */
    private static async rejected(row: DBUpload, err: UploadRejectedError): Promise<void> {
        console.warn(`UploadOutbox: ${row.name} refused by the server (${err.status}): ${err.message}`);
        const changed = await UploadOutbox.update(row.id, { state: 'failed', error: err.message });
        if (changed) UploadOutbox.onChange?.(changed as DBUpload);
    }

    private static async failed(row: DBUpload, err: unknown): Promise<void> {
        const message = err instanceof Error ? err.message : String(err);
        try {
            await withDbRetry(() => db.transaction('rw', db.upload, async () => {
                const current = await db.upload.get(row.id);
                if (!current || !isPendingUpload(current)) return;
                await db.upload.update(row.id, { state: 'waiting', attempts: (current.attempts || 0) + 1, error: message, updated: Date.now() });
            }));
        } catch (dbErr) {
            console.error(`UploadOutbox: failed to record the error for ${row.name}`, dbErr);
        }
    }
}

