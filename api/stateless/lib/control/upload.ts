/**
 * Resumable uploads between a phone and the API (TAK-NZ/CloudTAK#355).
 *
 * A session is a prefix in the asset bucket: `meta.json` says what is being sent, each chunk is an object named by its
 * byte offset, and the offset of the session is the end of the last chunk that follows on from the one before it. The
 * API runs as several tasks, so nothing is kept on local disk or in memory between requests, and the session id comes
 * from (user, kind, Data Sync, sha256), so asking again for the same file finds the same session.
 *
 * When the last chunk arrives the chunks are put together, the SHA-256 is checked against the one announced, and the
 * file goes where the single-request routes put it: the attachment store, a Data Sync on the TAK Server, or the
 * import pipeline. The TAK Server has no resumable upload and answers a repeated upload with another copy of the file,
 * so before sending it the TAK Server is asked whether it already has the hash.
 */
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { Readable } from 'node:stream';
import Err from '@openaddresses/batch-error';
import S3 from '../../../common/aws/s3.js';
import type ConfigStateless from '../../config.js';
import ImportControl from '../../../common/control/import.js';
import { Import_Status } from '../../../common/enums.js';
import stream2buffer from '../stream.js';
import type { TAKAPI } from '@tak-ps/node-tak';
import type { Static } from '@sinclair/typebox';
import type { MissionOptions } from '@tak-ps/node-tak/lib/api/mission';

export type UploadKind = 'attachment' | 'mission-file' | 'import';
export const UPLOAD_KINDS: ReadonlyArray<UploadKind> = ['attachment', 'mission-file', 'import'];

/** The largest file a session accepts */
export const MAX_UPLOAD_BYTES = 100 * 1000 * 1000;
export const MIN_CHUNK_BYTES = 16 * 1024;
export const MAX_CHUNK_BYTES = 2 * 1024 * 1024;
export const DEFAULT_CHUNK_BYTES = 256 * 1024;
/** A session that has not been touched for this long is no use to anyone, and a lock older than this is dead */
export const LOCK_STALE_MS = 15 * 60 * 1000;

export interface UploadMeta {
    id: string;
    user: string;
    kind: UploadKind;
    mission?: string;
    name: string;
    size: number;
    sha256: string;
    mime: string;
    chunk: number;
    created: string;
}

/** What the finishing step needs from the Data Sync of the request: a TAK API client and the Data Sync token */
export interface UploadTakContext {
    api: TAKAPI;
    opts: Static<typeof MissionOptions>;
    creatorUid: string;
}

export interface UploadState {
    id: string;
    size: number;
    offset: number;
    chunk: number;
    done: boolean;
    result?: unknown;
}

const CHUNK_KEY = /^[0-9]{12}$/;

export function clampChunk(wanted: number | undefined): number {
    if (!Number.isFinite(wanted) || wanted === undefined) return DEFAULT_CHUNK_BYTES;
    return Math.min(MAX_CHUNK_BYTES, Math.max(MIN_CHUNK_BYTES, Math.floor(wanted)));
}

/** The same file, sent by the same person to the same place, always has the same session */
export function sessionId(user: string, kind: UploadKind, mission: string | undefined, sha256: string): string {
    return crypto.createHash('sha256').update([user, kind, mission ?? '', sha256].join('\u0000')).digest('hex');
}

export default class UploadControl {
    config: ConfigStateless;
    importControl: ImportControl;

    constructor(config: ConfigStateless) {
        this.config = config;
        this.importControl = new ImportControl(config);
    }

    static prefix(id: string): string {
        return `upload/${id}/`;
    }

    static chunkKey(id: string, offset: number): string {
        return `${UploadControl.prefix(id)}${String(offset).padStart(12, '0')}`;
    }

    private async readJson<T>(key: string): Promise<T | undefined> {
        if (!(await S3.exists(key))) return undefined;
        const body = await stream2buffer(await S3.get(key));
        return JSON.parse(String(body)) as T;
    }

    async meta(id: string): Promise<UploadMeta | undefined> {
        return this.readJson<UploadMeta>(`${UploadControl.prefix(id)}meta.json`);
    }

    async result(id: string): Promise<{ result: unknown } | undefined> {
        return this.readJson<{ result: unknown }>(`${UploadControl.prefix(id)}done.json`);
    }

    /** The end of the chunks that follow on from each other from byte 0 */
    async offset(id: string): Promise<number> {
        const prefix = UploadControl.prefix(id);
        const chunks = (await S3.listAll(prefix))
            .filter((object) => object.Key && CHUNK_KEY.test(object.Key.slice(prefix.length)))
            .map((object) => ({ at: Number(object.Key!.slice(prefix.length)), size: object.Size ?? 0 }))
            .sort((a, b) => a.at - b.at);
        let end = 0;
        for (const chunk of chunks) {
            if (chunk.at !== end) break;
            end += chunk.size;
        }
        return end;
    }

    async state(meta: UploadMeta): Promise<UploadState> {
        const done = await this.result(meta.id);
        if (done) return { id: meta.id, size: meta.size, offset: meta.size, chunk: meta.chunk, done: true, result: done.result };
        return { id: meta.id, size: meta.size, offset: await this.offset(meta.id), chunk: meta.chunk, done: false };
    }

    /** Start a session, or find the one that is already there. A file the server already holds is done at once */
    async create(meta: Omit<UploadMeta, 'id' | 'created'>): Promise<UploadState> {
        const id = sessionId(meta.user, meta.kind, meta.mission, meta.sha256);
        const existing = await this.meta(id);
        if (existing) return this.state(existing);

        if (meta.kind === 'attachment' && !meta.mission) {
            const stored = await S3.list(`attachment/${meta.sha256}/`);
            if (stored.length) {
                return { id, size: meta.size, offset: meta.size, chunk: meta.chunk, done: true, result: { hash: meta.sha256 } };
            }
        }

        const created: UploadMeta = { ...meta, id, created: new Date().toISOString() };
        await S3.put(`${UploadControl.prefix(id)}meta.json`, JSON.stringify(created));
        return { id, size: created.size, offset: 0, chunk: created.chunk, done: false };
    }

    /** Take one chunk. `finish` runs once the last one is in */
    async append(
        meta: UploadMeta,
        at: number,
        body: Buffer,
        finish: () => Promise<UploadTakContext | undefined>,
    ): Promise<UploadState> {
        const done = await this.result(meta.id);
        if (done) return { id: meta.id, size: meta.size, offset: meta.size, chunk: meta.chunk, done: true, result: done.result };

        if (!body.length) throw new Err(400, null, 'The chunk is empty');
        if (body.length > MAX_CHUNK_BYTES) throw new Err(413, null, `A chunk is at most ${MAX_CHUNK_BYTES} bytes`);

        const current = await this.offset(meta.id);
        if (current >= meta.size) throw new Err(409, null, 'Every byte is in. Finish the upload');
        if (at !== current) throw new Err(409, null, `The upload is at byte ${current}, not ${at}`);
        if (current + body.length > meta.size) throw new Err(400, null, 'The chunk goes past the end of the file');

        await S3.put(UploadControl.chunkKey(meta.id, at), Readable.from([body]));

        const end = current + body.length;
        if (end < meta.size) return { id: meta.id, size: meta.size, offset: end, chunk: meta.chunk, done: false };

        const result = await this.finalize(meta, await finish());
        return { id: meta.id, size: meta.size, offset: meta.size, chunk: meta.chunk, done: true, result };
    }

    /** Every byte is in but the last step did not finish, for example because the TAK Server was not reachable */
    async complete(meta: UploadMeta, finish: () => Promise<UploadTakContext | undefined>): Promise<UploadState> {
        const done = await this.result(meta.id);
        if (done) return { id: meta.id, size: meta.size, offset: meta.size, chunk: meta.chunk, done: true, result: done.result };
        if (await this.offset(meta.id) < meta.size) throw new Err(409, null, 'Not every byte is in yet');
        const result = await this.finalize(meta, await finish());
        return { id: meta.id, size: meta.size, offset: meta.size, chunk: meta.chunk, done: true, result };
    }

    async cancel(meta: UploadMeta): Promise<void> {
        const objects = await S3.listAll(UploadControl.prefix(meta.id));
        await S3.delMany(objects.flatMap((object) => object.Key ? [object.Key] : []));
    }

    /** Only one task finishes a session: the lock is a conditional write, and one that is old enough is taken over */
    private async lock(id: string): Promise<boolean> {
        const key = `${UploadControl.prefix(id)}lock`;
        if (await S3.putIfAbsent(key, new Date().toISOString())) return true;
        const head = await S3.headOrNull(key);
        if (head?.LastModified && Date.now() - head.LastModified.getTime() < LOCK_STALE_MS) return false;
        await S3.del(key);
        return S3.putIfAbsent(key, new Date().toISOString());
    }

    private async finalize(meta: UploadMeta, tak: UploadTakContext | undefined): Promise<unknown> {
        const again = await this.result(meta.id);
        if (again) return again.result;
        if (!(await this.lock(meta.id))) throw new Err(409, null, 'The upload is being finished');

        const dir = path.join(os.tmpdir(), crypto.randomUUID());
        try {
            fs.mkdirSync(dir);
            const file = path.join(dir, meta.name);
            await this.assemble(meta, file);

            const result = await this.deliver(meta, file, tak);
            await S3.put(`${UploadControl.prefix(meta.id)}done.json`, JSON.stringify({ result }));

            // The chunks are not needed any more. The bucket expires whatever is left
            const objects = await S3.listAll(UploadControl.prefix(meta.id));
            await S3.delMany(objects.flatMap((object) => object.Key && CHUNK_KEY.test(object.Key.slice(UploadControl.prefix(meta.id).length)) ? [object.Key] : []));
            return result;
        } catch (err) {
            await S3.del(`${UploadControl.prefix(meta.id)}lock`).catch(() => undefined);
            throw err;
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    }

    /** Put the chunks together in order and check the SHA-256 of the whole */
    private async assemble(meta: UploadMeta, file: string): Promise<void> {
        const prefix = UploadControl.prefix(meta.id);
        const chunks = (await S3.listAll(prefix))
            .filter((object) => object.Key && CHUNK_KEY.test(object.Key.slice(prefix.length)))
            .sort((a, b) => a.Key!.localeCompare(b.Key!));

        const hash = crypto.createHash('sha256');
        const out = fs.createWriteStream(file);
        try {
            for (const chunk of chunks) {
                await pipeline(
                    await S3.get(chunk.Key!),
                    new Transform({
                        transform(data, _enc, cb) {
                            hash.update(data);
                            cb(null, data);
                        },
                    }),
                    out,
                    { end: false },
                );
            }
        } finally {
            out.end();
            await new Promise((resolve) => out.once('close', resolve));
        }

        const written = fs.statSync(file).size;
        if (written !== meta.size) throw new Err(422, null, `The file is ${written} bytes, not the ${meta.size} announced`);
        if (hash.digest('hex') !== meta.sha256) {
            await this.cancel(meta);
            throw new Err(422, null, 'The file does not match its SHA-256. Send it again');
        }
    }

    private async deliver(meta: UploadMeta, file: string, tak: UploadTakContext | undefined): Promise<unknown> {
        if (meta.kind === 'import') return this.deliverImport(meta, file);

        if (meta.kind === 'attachment') {
            await S3.put(`attachment/${meta.sha256}/${meta.name}`, fs.createReadStream(file));
            if (meta.mission) {
                if (!tak) throw new Err(400, null, 'A Data Sync is needed for this upload');
                await this.toDataSync(meta, file, tak);
            }
            return { hash: meta.sha256 };
        }

        if (!tak) throw new Err(400, null, 'A Data Sync is needed for this upload');
        return this.toDataSync(meta, file, tak);
    }

    /**
     * Send the file to the TAK Server and attach it to the Data Sync. A repeated upload to the TAK Server makes another
     * copy, so a hash it already has is attached as it is
     */
    private async toDataSync(meta: UploadMeta, file: string, tak: UploadTakContext): Promise<unknown> {
        let hash = meta.sha256;
        if (!(await UploadControl.takHas(tak.api, meta.sha256))) {
            const content = await tak.api.Files.upload({
                name: meta.name,
                contentLength: meta.size,
                keywords: [],
                creatorUid: tak.creatorUid,
            }, fs.createReadStream(file));
            hash = content.Hash;
        }
        return await tak.api.Mission.attachContents(meta.mission!, { hashes: [hash] }, tak.opts);
    }

    /** Whether the TAK Server holds content with this hash. An answer that is not a clear "no" counts as a no */
    static async takHas(api: TAKAPI, hash: string): Promise<boolean> {
        try {
            const body = await api.Files.download(hash);
            (body as Readable).destroy?.();
            return true;
        } catch {
            return false;
        }
    }

    /** The same steps as `PUT /api/import`: a row that is not picked up until the file is whole */
    private async deliverImport(meta: UploadMeta, file: string): Promise<unknown> {
        const uid = crypto.randomUUID();
        const ext = path.parse(meta.name).ext;
        await this.config.models.Import.generate({
            name: meta.name,
            username: meta.user,
            id: uid,
            status: Import_Status.EMPTY,
        });
        try {
            await S3.put(`import/${uid}${ext}`, fs.createReadStream(file));
            await this.config.models.Import.commit(uid, {
                status: Import_Status.PENDING,
                error: null,
            });
        } catch (err) {
            await this.importControl.fail(uid, err);
            throw err;
        }
        return { imports: [{ file: meta.name, uid, ext }] };
    }
}
