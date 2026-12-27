process.env.SigningSecret = 'coe-wildland-fire';
import test from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import Sinon from 'sinon';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import Flight from './flight.js';
import S3 from '../common/aws/s3.js';
import stream2buffer from '../stateless/lib/stream.js';
import { MAX_UPLOAD_BYTES } from '../stateless/lib/control/upload.js';

const flight = new Flight();

flight.init({ takserver: true });
flight.takeoff();
flight.user();
flight.user({ username: 'other', admin: false });

/** The asset bucket, in memory: enough of S3 for the upload sessions */
const bucket = new Map<string, { body: Buffer; at: Date }>();

async function bytesOf(body: Readable | string): Promise<Buffer> {
    return typeof body === 'string' ? Buffer.from(body) : await stream2buffer(body);
}

function fakeS3() {
    bucket.clear();
    Sinon.stub(S3, 'put').callsFake(async (key, body) => {
        bucket.set(key, { body: await bytesOf(body), at: new Date() });
    });
    Sinon.stub(S3, 'putIfAbsent').callsFake(async (key, body) => {
        if (bucket.has(key)) return false;
        bucket.set(key, { body: Buffer.from(body), at: new Date() });
        return true;
    });
    Sinon.stub(S3, 'get').callsFake(async (key) => {
        const found = bucket.get(key);
        if (!found) throw new Error(`No such key ${key}`);
        return Readable.from([found.body]);
    });
    Sinon.stub(S3, 'exists').callsFake(async (key) => bucket.has(key));
    Sinon.stub(S3, 'headOrNull').callsFake(async (key) => {
        const found = bucket.get(key);
        return found ? { LastModified: found.at, ContentLength: found.body.length, $metadata: {} } : null;
    });
    const listing = async (prefix: string) => [...bucket.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({ Key: key, Size: value.body.length, LastModified: value.at }));
    Sinon.stub(S3, 'list').callsFake(listing);
    Sinon.stub(S3, 'listAll').callsFake(listing);
    Sinon.stub(S3, 'delMany').callsFake(async (keys) => { for (const key of keys) bucket.delete(key); });
    Sinon.stub(S3, 'del').callsFake(async (key) => { bucket.delete(key); });
}

const sha = (data: Buffer) => crypto.createHash('sha256').update(data).digest('hex');
const admin = () => ({ bearer: flight.token.admin });

async function start(file: Buffer, over: Record<string, unknown> = {}, user = 'admin') {
    return await flight.fetch('/api/upload', {
        method: 'POST',
        auth: { bearer: flight.token[user] },
        body: { kind: 'attachment', name: 'photo.jpg', size: file.length, sha256: sha(file), chunk: 16384, ...over },
    }, false);
}

async function send(id: string, at: number, chunk: Buffer, user = 'admin') {
    return await flight.fetch(`/api/upload/${id}`, {
        method: 'PATCH',
        auth: { bearer: flight.token[user] },
        headers: { 'Content-Type': 'application/octet-stream', 'Upload-Offset': String(at) },
        body: chunk,
    }, false);
}

const file = crypto.randomBytes(50_000);
const part = (n: number) => file.subarray(n * 16384, Math.min(file.length, (n + 1) * 16384));

test('POST: api/upload - starts a session at byte 0 and finds the same one again', async () => {
    fakeS3();
    try {
        const first = await start(file);
        assert.equal(first.status, 200, JSON.stringify(first.body));
        assert.equal(first.body.offset, 0);
        assert.equal(first.body.done, false);
        assert.equal(first.body.chunk, 16384);

        const again = await start(file);
        assert.equal(again.body.id, first.body.id);

        // Not the same place, so not the same session
        const other = await start(file, { kind: 'import' });
        assert.notEqual(other.body.id, first.body.id);
    } finally {
        Sinon.restore();
    }
});

test('PATCH: api/upload/:upload - sends chunks, resumes, and stores the file when the last one is in', async () => {
    fakeS3();
    try {
        const { body: session } = await start(file);

        const one = await send(session.id, 0, part(0));
        assert.equal(one.status, 200, JSON.stringify(one.body));
        assert.equal(one.body.offset, 16384);
        assert.equal(one.body.done, false);

        // A chunk the server already has, as when the answer to the first never arrived
        const replay = await send(session.id, 0, part(0));
        assert.equal(replay.status, 409);
        const where = await flight.fetch(`/api/upload/${session.id}`, { method: 'GET', auth: admin() }, true);
        assert.equal(where.body.offset, 16384);

        // A chunk that skips ahead
        assert.equal((await send(session.id, 32768, part(2))).status, 409);

        assert.equal((await send(session.id, 16384, part(1))).body.offset, 32768);
        assert.equal((await send(session.id, 32768, part(2))).body.offset, 49152);
        const last = await send(session.id, 49152, part(3));
        assert.equal(last.status, 200, JSON.stringify(last.body));
        assert.equal(last.body.done, true);
        assert.deepEqual(last.body.result, { hash: sha(file) });

        assert.deepEqual(bucket.get(`attachment/${sha(file)}/photo.jpg`)?.body, file);
        assert.ok(![...bucket.keys()].some((key) => /\/[0-9]{12}$/.test(key)), 'the chunks are gone');

        // Asking again for a file that is stored is done at once, and so is a repeat of the last chunk
        const again2 = await start(file);
        assert.equal(again2.body.done, true, 'asking again after it is stored: ' + JSON.stringify(again2.body));
        const repeat = await send(session.id, 49152, part(3));
        assert.equal(repeat.body.done, true, 'a repeat of the last chunk: ' + JSON.stringify(repeat.body));
    } finally {
        Sinon.restore();
    }
});

test('PATCH: api/upload/:upload - refuses a file that is not the one announced and drops the session', async () => {
    fakeS3();
    try {
        const wrong = Buffer.concat([file.subarray(0, 100), Buffer.from('tampered')]);
        const { body: session } = await start(wrong, { sha256: sha(file.subarray(0, 108)), chunk: 16384 });
        const res = await send(session.id, 0, wrong);
        assert.equal(res.status, 422, JSON.stringify(res.body));
        assert.equal((await flight.fetch(`/api/upload/${session.id}`, { method: 'GET', auth: admin() }, false)).status, 404);
        assert.equal([...bucket.keys()].some((key) => key.startsWith('attachment/')), false);
    } finally {
        Sinon.restore();
    }
});

test('PATCH: api/upload/:upload - refuses empty chunks, chunks past the end and bodies that are not bytes', async () => {
    fakeS3();
    try {
        const small = crypto.randomBytes(100);
        const { body: session } = await start(small);
        assert.equal((await send(session.id, 0, Buffer.alloc(0))).status, 400);
        assert.equal((await send(session.id, 0, Buffer.concat([small, Buffer.from('x')]))).status, 400);
        const res = await flight.fetch(`/api/upload/${session.id}`, {
            method: 'PATCH',
            auth: admin(),
            headers: { 'Upload-Offset': '0' },
            body: { not: 'bytes' },
        }, false);
        assert.equal(res.status, 400);
        const noOffset = await flight.fetch(`/api/upload/${session.id}`, {
            method: 'PATCH',
            auth: admin(),
            headers: { 'Content-Type': 'application/octet-stream' },
            body: small,
        }, false);
        assert.equal(noOffset.status, 400);
    } finally {
        Sinon.restore();
    }
});

test('POST: api/upload - refuses what it should before any byte is sent', async () => {
    fakeS3();
    try {
        const big = await start(file, { size: MAX_UPLOAD_BYTES + 1 });
        assert.equal(big.status, 413);
        assert.equal((await start(file, { sha256: 'abc' })).status, 400);
        assert.equal((await start(file, { kind: 'mission-file' })).status, 400, 'a mission-file needs a Data Sync');
        assert.equal((await start(file, { kind: 'import', mission: 'x' })).status, 400, 'an import does not go to a Data Sync');
        assert.equal((await start(file, { kind: 'other' })).status, 400);
        const named = await start(file, { name: '../../etc/passwd' });
        assert.equal(named.status, 200);
        const sent = await send(named.body.id, 0, part(0));
        assert.equal(sent.status, 200);
        assert.ok(![...bucket.keys()].some((key) => key.includes('..')), 'only the file name is used');
    } finally {
        Sinon.restore();
    }
});

test('GET and DELETE: api/upload/:upload - belong to the person who started it', async () => {
    fakeS3();
    try {
        const { body: session } = await start(file);
        await send(session.id, 0, part(0));

        const theirs = await flight.fetch(`/api/upload/${session.id}`, { method: 'GET', auth: { bearer: flight.token.other } }, false);
        assert.equal(theirs.status, 404);
        assert.equal((await send(session.id, 16384, part(1), 'other')).status, 404);
        const cancelByOther = await flight.fetch(`/api/upload/${session.id}`, { method: 'DELETE', auth: { bearer: flight.token.other } }, false);
        assert.equal(cancelByOther.status, 404);

        const cancelled = await flight.fetch(`/api/upload/${session.id}`, { method: 'DELETE', auth: admin() }, true);
        assert.equal(cancelled.status, 200);
        assert.equal([...bucket.keys()].length, 0, 'nothing is left of the session');
        assert.equal((await flight.fetch(`/api/upload/${session.id}`, { method: 'GET', auth: admin() }, false)).status, 404);
    } finally {
        Sinon.restore();
    }
});

test('POST: api/upload - another person sending the same file does not share the session', async () => {
    fakeS3();
    try {
        const mine = await start(file);
        const theirs = await start(file, {}, 'other');
        assert.notEqual(mine.body.id, theirs.body.id);
    } finally {
        Sinon.restore();
    }
});

const MISSION = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

/** A TAK Server that holds the files it is given, counts uploads and attaches, and can be told to fail */
function tak(state: { has: Set<string>; uploads: number; attached: string[]; failAttach: boolean; limit?: number }) {
    // Ahead of the default handlers, which answer the file config too
    flight.tak.mockMarti.unshift(async (request: IncomingMessage, response: ServerResponse) => {
        if (!request.method || !request.url) return false;
        const url = new URL(request.url, 'https://localhost');
        if (request.method === 'GET' && url.pathname === '/Marti/api/files/config') {
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify({ uploadSizeLimit: state.limit ?? 400 }));
            return true;
        }
        if (request.method === 'GET' && url.pathname === '/Marti/sync/content') {
            const hash = url.searchParams.get('hash') || '';
            if (!state.has.has(hash)) {
                response.statusCode = 404;
                response.end('not found');
            } else {
                response.setHeader('Content-Type', 'application/octet-stream');
                response.end('content');
            }
            return true;
        }
        if (request.method === 'POST' && url.pathname === '/Marti/sync/upload') {
            const data = await stream2buffer(request);
            state.uploads++;
            state.has.add(sha(data));
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify({
                UID: 'uid', SubmissionDateTime: new Date().toISOString(), Keywords: [], MIMEType: 'application/octet-stream',
                SubmissionUser: 'admin', PrimaryKey: String(state.uploads), Hash: sha(data), CreatorUid: 'admin', Name: url.searchParams.get('name'),
            }));
            return true;
        }
        if (request.method === 'PUT' && url.pathname.endsWith('/contents')) {
            const body = JSON.parse(String(await stream2buffer(request)));
            if (state.failAttach) {
                response.statusCode = 500;
                response.end('boom');
                return true;
            }
            state.attached.push(...body.hashes);
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify({ version: '3', type: 'Mission', data: {} }));
            return true;
        }
        return false;
    });
}

async function sendAll(id: string, data: Buffer, user = 'admin') {
    let last;
    for (let at = 0; at < data.length; at += 16384) last = await send(id, at, data.subarray(at, at + 16384), user);
    return last!;
}

test('PATCH: api/upload/:upload - a mission-file goes to the TAK Server once and is attached', async () => {
    fakeS3();
    const state = { has: new Set<string>(), uploads: 0, attached: [] as string[], failAttach: false };
    tak(state);
    try {
        const { body: session } = await start(file, { kind: 'mission-file', mission: MISSION, name: 'plan.pdf' });
        assert.equal(session.done, false, JSON.stringify(session));
        const last = await sendAll(session.id, file);
        assert.equal(last.status, 200, JSON.stringify(last.body));
        assert.equal(last.body.done, true);
        assert.equal(state.uploads, 1);
        assert.deepEqual(state.attached, [sha(file)]);
    } finally {
        Sinon.restore();
        flight.tak.reset();
    }
});

test('PATCH: api/upload/:upload - a file the TAK Server already holds is attached, not sent again', async () => {
    fakeS3();
    const state = { has: new Set<string>([sha(file)]), uploads: 0, attached: [] as string[], failAttach: false };
    tak(state);
    try {
        const { body: session } = await start(file, { kind: 'mission-file', mission: MISSION, name: 'plan.pdf' });
        const last = await sendAll(session.id, file);
        assert.equal(last.body.done, true, JSON.stringify(last.body));
        assert.equal(state.uploads, 0, 'no second copy on the TAK Server');
        assert.deepEqual(state.attached, [sha(file)]);
    } finally {
        Sinon.restore();
        flight.tak.reset();
    }
});

test('POST: api/upload/:upload/finish - runs the last step again after the TAK Server failed', async () => {
    fakeS3();
    const state = { has: new Set<string>(), uploads: 0, attached: [] as string[], failAttach: true };
    tak(state);
    try {
        const { body: session } = await start(file, { kind: 'mission-file', mission: MISSION, name: 'plan.pdf' });
        const failed = await sendAll(session.id, file);
        assert.notEqual(failed.status, 200, 'the TAK Server refused the attach');
        const now = await flight.fetch(`/api/upload/${session.id}`, { method: 'GET', auth: admin() }, false);
        assert.equal(now.body.offset, file.length, 'every byte is in');
        assert.equal(now.body.done, false);

        state.failAttach = false;
        const finished = await flight.fetch(`/api/upload/${session.id}/finish`, { method: 'POST', auth: admin() }, false);
        assert.equal(finished.status, 200, JSON.stringify(finished.body));
        assert.equal(finished.body.done, true);
        assert.equal(state.uploads, 1, 'the file was already on the TAK Server from the first try, and is not sent twice');
        assert.deepEqual(state.attached, [sha(file)]);
    } finally {
        Sinon.restore();
        flight.tak.reset();
    }
});

test('POST: api/upload - a file larger than the TAK Server accepts is refused up front', async () => {
    fakeS3();
    tak({ has: new Set(), uploads: 0, attached: [], failAttach: false, limit: 0.00001 });
    try {
        const res = await start(file, { kind: 'mission-file', mission: MISSION, name: 'plan.pdf' });
        assert.equal(res.status, 413, JSON.stringify(res.body));
    } finally {
        Sinon.restore();
        flight.tak.reset();
    }
});

test('PATCH: api/upload/:upload - an import is stored and left for the import worker', async () => {
    fakeS3();
    try {
        const kml = Buffer.from('<kml/>');
        const { body: session } = await start(kml, { kind: 'import', name: 'places.kml' });
        const last = await send(session.id, 0, kml);
        assert.equal(last.status, 200, JSON.stringify(last.body));
        const [imported] = last.body.result.imports;
        assert.equal(imported.file, 'places.kml');
        assert.equal(imported.ext, '.kml');
        assert.deepEqual(bucket.get(`import/${imported.uid}.kml`)?.body, kml);

        const row = await flight.fetch(`/api/import/${imported.uid}`, { method: 'GET', auth: admin() }, false);
        assert.equal(row.status, 200, JSON.stringify(row.body));
        assert.equal(row.body.status, 'Pending');
    } finally {
        Sinon.restore();
    }
});

test('PATCH: api/upload/:upload - two chunks at once do not make a mess', async () => {
    fakeS3();
    try {
        const { body: session } = await start(file);
        const both = await Promise.all([send(session.id, 0, part(0)), send(session.id, 0, part(0))]);
        assert.ok(both.some((res) => res.status === 200), 'one of them is taken');
        const where = await flight.fetch(`/api/upload/${session.id}`, { method: 'GET', auth: admin() }, false);
        assert.equal(where.body.offset, 16384);
    } finally {
        Sinon.restore();
    }
});
