import path from 'node:path';
import { Type } from '@sinclair/typebox';
import Schema from '@openaddresses/batch-schema';
import Err from '@openaddresses/batch-error';
import Auth from '../../common/auth.js';
import { StandardResponse } from '../../common/types.js';
import MissionControl from '../lib/control/mission.js';
import UploadControl, {
    MAX_UPLOAD_BYTES,
    UPLOAD_KINDS,
    clampChunk,
} from '../lib/control/upload.js';
import type { UploadMeta, UploadTakContext } from '../lib/control/upload.js';
import type ConfigStateless from '../config.js';

const UploadState = Type.Object({
    id: Type.String(),
    size: Type.Integer({ description: 'Bytes in the whole file' }),
    offset: Type.Integer({ description: 'Bytes the server holds, from the start. Send the next chunk from here' }),
    chunk: Type.Integer({ description: 'Bytes to send in each chunk' }),
    done: Type.Boolean(),
    result: Type.Optional(Type.Unknown({ description: 'What the single-request route for this kind would have answered, once done' })),
});

export default async function router(schema: Schema, config: ConfigStateless) {
    const uploads = new UploadControl(config);
    const missionControl = new MissionControl(config);

    /** The session of a request, when it is the caller's own */
    async function session(req: Parameters<typeof Auth.as_user>[1], id: string): Promise<{ meta: UploadMeta; email: string }> {
        const user = await Auth.as_user(config, req);
        const meta = await uploads.meta(id);
        // Another person's session is not shown to exist
        if (!meta || meta.user !== user.email) throw new Err(404, null, 'The upload was not found. It may have expired');
        return { meta, email: user.email };
    }

    /** The TAK Server client and Data Sync token, for uploads that end in a Data Sync */
    async function tak(req: Parameters<typeof Auth.as_user>[1], meta: Pick<UploadMeta, 'mission'>): Promise<UploadTakContext | undefined> {
        if (!meta.mission) return undefined;
        const scoped = await missionControl.scoped(req, meta.mission);
        return { api: scoped.api, opts: scoped.opts, creatorUid: scoped.username };
    }

    await schema.post('/upload', {
        name: 'Start Upload',
        group: 'Upload',
        description: `Start an upload that can be sent in chunks and resumed, or find the one already started for the same file.
            The same file sent by the same person to the same place always has the same upload. If the server already holds the file the answer is done.`,
        body: Type.Object({
            kind: Type.Union(UPLOAD_KINDS.map((kind) => Type.Literal(kind))),
            name: Type.String({ minLength: 1, maxLength: 255 }),
            size: Type.Integer({ minimum: 1, description: 'Bytes in the whole file' }),
            sha256: Type.String({ pattern: '^[0-9a-f]{64}$', description: 'SHA-256 of the whole file, lower case hex' }),
            mime: Type.Optional(Type.String()),
            mission: Type.Optional(Type.String({ description: 'GUID of the Data Sync. Needed for mission-file, optional for attachment' })),
            chunk: Type.Optional(Type.Integer({ description: 'Bytes per chunk the sender would like. The answer says what it is' })),
        }),
        res: UploadState,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const user = await Auth.as_user(config, req);
            const name = path.basename(req.body.name);
            if (!name || name === '.' || name === '..') throw new Err(400, null, 'The file needs a name');
            if (req.body.size > MAX_UPLOAD_BYTES) {
                throw new Err(413, null, `Files can be at most ${Math.floor(MAX_UPLOAD_BYTES / 1000000)} MB`);
            }
            if (req.body.kind === 'mission-file' && !req.body.mission) throw new Err(400, null, 'mission-file needs a mission');
            if (req.body.kind === 'import' && req.body.mission) throw new Err(400, null, 'An import does not go to a mission');

            // Asked now so the person is refused before any byte is sent
            const ctx = await tak(req, req.body);
            if (ctx) {
                try {
                    const limit = await ctx.api.fetch(new URL('/Marti/api/files/config', ctx.api.url), { method: 'GET' }) as { uploadSizeLimit?: number };
                    if (typeof limit.uploadSizeLimit === 'number' && req.body.size > limit.uploadSizeLimit * 1000000) {
                        throw new Err(413, null, `The TAK Server accepts files up to ${limit.uploadSizeLimit} MB`);
                    }
                } catch (err) {
                    if (err instanceof Err && err.status === 413) throw err;
                    // A TAK Server that does not say is asked at the end instead
                }
            }

            res.json(await uploads.create({
                user: user.email,
                kind: req.body.kind,
                mission: req.body.mission,
                name,
                size: req.body.size,
                sha256: req.body.sha256,
                mime: req.body.mime || 'application/octet-stream',
                chunk: clampChunk(req.body.chunk),
            }));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/upload/:upload', {
        name: 'Get Upload',
        group: 'Upload',
        description: 'Where an upload is. Send the next chunk from `offset`',
        params: Type.Object({ upload: Type.String() }),
        res: UploadState,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const { meta } = await session(req, req.params.upload);
            res.json(await uploads.state(meta));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.patch('/upload/:upload', {
        name: 'Send Upload Chunk',
        group: 'Upload',
        description: `Send the next chunk of the file as the body, with the byte it starts at in the Upload-Offset header.
            An offset other than where the upload is answers 409: ask for the upload and carry on from there.
            The answer to the last chunk comes after the file has been put together and delivered.`,
        params: Type.Object({ upload: Type.String() }),
        body: { 'application/octet-stream': true },
        res: UploadState,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const { meta } = await session(req, req.params.upload);
            const at = Number(req.headers['upload-offset']);
            if (!Number.isInteger(at) || at < 0) throw new Err(400, null, 'Upload-Offset must be the byte this chunk starts at');
            const body: unknown = req.body;
            if (!Buffer.isBuffer(body)) throw new Err(400, null, 'The body must be application/octet-stream');
            res.json(await uploads.append(meta, at, body, () => tak(req, meta)));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.post('/upload/:upload/finish', {
        name: 'Finish Upload',
        group: 'Upload',
        description: 'Run the last step again when every byte is in but the answer to the last chunk was an error or never arrived',
        params: Type.Object({ upload: Type.String() }),
        res: UploadState,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const { meta } = await session(req, req.params.upload);
            res.json(await uploads.complete(meta, () => tak(req, meta)));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.delete('/upload/:upload', {
        name: 'Cancel Upload',
        group: 'Upload',
        description: 'Throw away what has been sent',
        params: Type.Object({ upload: Type.String() }),
        res: StandardResponse,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const { meta } = await session(req, req.params.upload);
            await uploads.cancel(meta);
            res.json({ status: 200, message: 'Upload cancelled' });
        } catch (err) {
            Err.respond(err, res);
        }
    });
}
