import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import Flight from './flight.js';
import stream2buffer from '../stateless/lib/stream.js';
import { parseChecklist, parseTask } from '../stateless/lib/excheck/xml.js';

const flight = new Flight();

flight.init({ takserver: true });
flight.takeoff();
flight.user();

const fixture = (name: string) => fs.readFileSync(new URL(`./fixtures/excheck/${name}`, import.meta.url), 'utf8');

const CHECKLIST = '8d2f4c1e-7b0a-4f0e-9a52-0b1c4f6a1111';
const TASK = 'b0000000-0000-4000-8000-000000000003';
const IDENTITY = 'ANDROID-CloudTAK-admin@example.com';

type Seen = { method: string; path: string; query: URLSearchParams; contentType?: string; body: string; token?: string };

/** Answer ExCheck requests on the mock TAK Server and record what arrived */
function tak(
    answer: (seen: Seen) => { status?: number; type?: string; body?: string } | undefined,
): Array<Seen> {
    const requests: Array<Seen> = [];

    flight.tak.mockMarti.unshift(async (request: IncomingMessage, response: ServerResponse) => {
        if (!request.method || !request.url) return false;
        const url = new URL(request.url, 'https://tak.example');
        if (!url.pathname.startsWith('/Marti/api/excheck') && !url.pathname.startsWith('/Marti/api/missions/') && !url.pathname.startsWith('/Marti/sync/') && !url.pathname.startsWith('/Marti/api/files/')) return false;

        const seen: Seen = {
            method: request.method,
            path: url.pathname,
            query: url.searchParams,
            contentType: request.headers['content-type'],
            body: (await stream2buffer(request)).toString(),
            token: request.headers['missionauthorization'] ? String(request.headers['missionauthorization']) : undefined,
        };
        requests.push(seen);

        const reply = answer(seen);
        if (!reply) return false;

        response.statusCode = reply.status ?? 200;
        response.setHeader('Content-Type', reply.type ?? 'application/xml');
        response.write(reply.body ?? '');
        response.end();
        return true;
    });

    return requests;
}

const auth = () => ({ bearer: flight.token.admin });

test('GET: api/marti/excheck/checklist - lists checklists as JSON on the TAK connection of the user', async () => {
    try {
        const seen = tak(() => ({ body: fixture('active.xml') }));

        const res = await flight.fetch('/api/marti/excheck/checklist', { method: 'GET', auth: auth() }, true);

        assert.equal(res.body.total, 2);
        assert.equal(res.body.items[0].name, 'Waimakariri cordon');
        assert.equal(res.body.items[0].creatorCallsign, 'ALEX-IC');
        assert.equal(res.headers.get('cache-control'), 'no-store');
        assert.equal(seen[0].path, '/Marti/api/excheck/checklist/active');
        assert.equal(seen[0].query.get('clientUid'), IDENTITY);
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});

test('GET: api/marti/excheck/checklist - needs a signed in user', async () => {
    try {
        const seen = tak(() => ({ body: fixture('active.xml') }));

        const res = await flight.fetch('/api/marti/excheck/checklist', { method: 'GET' }, false);

        assert.equal(res.status, 401);
        assert.equal(seen.length, 0);
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});

test('GET: api/marti/excheck/checklist/:checklist - the checklist with its tasks', async () => {
    try {
        const seen = tak(() => ({ body: fixture('checklist.xml') }));

        const res = await flight.fetch(`/api/marti/excheck/checklist/${CHECKLIST}`, { method: 'GET', auth: auth() }, true);

        assert.deepEqual(res.body, parseChecklist(fixture('checklist.xml')));
        assert.equal(seen[0].path, `/Marti/api/excheck/checklist/${CHECKLIST}`);
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});

test('GET: api/marti/excheck/checklist/:checklist/progress - counts for a card', async () => {
    try {
        tak(() => ({ body: fixture('checklist.xml') }));

        const res = await flight.fetch(`/api/marti/excheck/checklist/${CHECKLIST}/progress`, { method: 'GET', auth: auth() }, true);

        assert.equal(res.body.uid, CHECKLIST);
        assert.equal(res.body.name, 'Waimakariri cordon');
        assert.equal(res.body.total, 4);
        assert.equal(res.body.done, 2);
        // The fixture's due times are in the past and one task is Late
        assert.equal(res.body.overdue, 2);
        assert.ok(!Number.isNaN(Date.parse(res.body.read)));
        assert.deepEqual(res.body.missions, ['Op Kauri']);
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});

test('GET: api/marti/excheck/checklist/:checklist - TAK Server answers become short errors', async () => {
    try {
        const missing = tak(() => ({ status: 404, type: 'text/html', body: '<html>Not Found</html>' }));
        let res = await flight.fetch('/api/marti/excheck/checklist/nope', { method: 'GET', auth: auth() }, false);
        assert.equal(res.status, 404);
        assert.equal(missing.length, 1);
        flight.tak.reset();

        tak(() => ({ status: 500, type: 'text/html', body: '<html>java.lang.NullPointerException</html>' }));
        res = await flight.fetch('/api/marti/excheck/checklist/nope', { method: 'GET', auth: auth() }, false);
        assert.equal(res.status, 502);
        assert.ok(!JSON.stringify(res.body).includes('NullPointer'));
        flight.tak.reset();

        tak(() => ({ body: '<html>Login</html>' }));
        res = await flight.fetch('/api/marti/excheck/checklist/nope', { method: 'GET', auth: auth() }, false);
        assert.equal(res.status, 502);
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});

test('PUT: api/marti/excheck/checklist/:checklist/task/:task - sends the whole task as XML', async () => {
    try {
        const seen = tak(() => ({ status: 201, body: '' }));
        const task = parseChecklist(fixture('checklist.xml')).tasks[2];

        const res = await flight.fetch(`/api/marti/excheck/checklist/${CHECKLIST}/task/${TASK}`, {
            method: 'PUT',
            auth: auth(),
            body: { ...task, status: 'Complete', completeBy: 'SAM', completeDTG: '2026-12-12T10:12:00.000Z' },
        }, true);

        assert.deepEqual(res.body, { created: true });
        assert.equal(seen[0].method, 'PUT');
        assert.equal(seen[0].path, `/Marti/api/excheck/checklist/${CHECKLIST}/task/${TASK}`);
        assert.equal(seen[0].contentType, 'application/xml');
        assert.equal(seen[0].query.get('clientUid'), IDENTITY);

        const sent = parseTask(seen[0].body);
        assert.equal(sent.uid, TASK);
        assert.equal(sent.status, 'Complete');
        assert.equal(sent.completeBy, 'SAM');
        assert.deepEqual(sent.values, task.values);
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});

test('PUT: api/marti/excheck/checklist/:checklist/task/:task - a blank UID takes the one in the path, another one is refused', async () => {
    try {
        const seen = tak(() => ({ status: 200, body: '' }));
        const task = { number: 1, lineBreak: false, bgColor: '', values: ['One'], status: 'Pending' };

        let res = await flight.fetch(`/api/marti/excheck/checklist/${CHECKLIST}/task/${TASK}`, {
            method: 'PUT',
            auth: auth(),
            body: { ...task, uid: '' },
        }, true);
        assert.deepEqual(res.body, { created: false });
        assert.equal(parseTask(seen[0].body).uid, TASK);

        res = await flight.fetch(`/api/marti/excheck/checklist/${CHECKLIST}/task/${TASK}`, {
            method: 'PUT',
            auth: auth(),
            body: { ...task, uid: 'another' },
        }, false);
        assert.equal(res.status, 400);
        assert.equal(seen.length, 1);
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});

test('DELETE: api/marti/excheck/checklist/:checklist - stops the checklist', async () => {
    try {
        const seen = tak(() => ({ body: '' }));

        const res = await flight.fetch(`/api/marti/excheck/checklist/${CHECKLIST}`, { method: 'DELETE', auth: auth() }, true);

        assert.deepEqual(res.body, { status: 200, message: 'Checklist Stopped' });
        assert.equal(seen[0].method, 'POST');
        assert.equal(seen[0].path, `/Marti/api/excheck/${CHECKLIST}/stop`);
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});

test('POST: api/marti/excheck/template/:template/start - starts a checklist as the user', async () => {
    try {
        const seen = tak(() => ({ body: fixture('checklist.xml') }));

        const res = await flight.fetch('/api/marti/excheck/template/tpl-1/start', {
            method: 'POST',
            auth: auth(),
            body: { name: 'Waimakariri cordon', description: 'Rakaia & Kaiapoi', startTime: '2026-12-12T09:40:00.000Z' },
        }, true);

        assert.equal(res.body.details.name, 'Waimakariri cordon');
        assert.equal(seen[0].method, 'POST');
        assert.equal(seen[0].path, '/Marti/api/excheck/tpl-1/start');
        assert.equal(seen[0].query.get('clientUid'), IDENTITY);
        assert.ok(seen[0].query.get('callsign'));
        assert.equal(seen[0].query.get('name'), 'Waimakariri cordon');
        assert.equal(seen[0].query.get('description'), 'Rakaia & Kaiapoi');
        assert.equal(seen[0].query.get('startTime'), '2026-12-12T09:40:00.000Z');
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});

/** What the TAK Server answers for a Mission by name or by its GUID */
const MISSION_GUID = 'f3a1c2d4-0000-4000-8000-000000000001';
function mission(over: Record<string, unknown> = {}): string {
    return JSON.stringify({
        version: '3',
        type: 'Mission',
        nodeId: 'node',
        data: [{
            name: CHECKLIST, guid: MISSION_GUID, tool: 'ExCheck', description: '', creatorUid: IDENTITY,
            groups: ['Police', 'FENZ'], externalData: [], ...over,
        }],
    });
}
/**
 * The Mission API as the TAK Server answers it: a Mission by name, or by GUID at /guid/, which is not found for anything but the
 * real GUID. The Mission of a checklist is named with the checklist's UID, which looks like a GUID but is not one
 */
function missionApi(request: Seen, over: Record<string, unknown> = {}): { status?: number; type: string; body: string } {
    const byGuid = /^\/Marti\/api\/missions\/guid\/([^/]+)/.exec(request.path);
    if (byGuid && byGuid[1] !== MISSION_GUID) return { status: 404, type: 'text/plain', body: 'No Mission' };
    return { type: 'application/json', body: mission(over) };
}
/**
 * A Mission API that behaves as the TAK Server on Dev did: a change of the channels is only made with the token of the owner's
 * subscription, and without it the server still answers 200 and changes nothing. A channel the user is not in is refused
 */
function channelServer(opts: { groups?: string[]; owner?: boolean; mine?: string[] } = {}) {
    const state = { groups: opts.groups ?? ['Police', 'FENZ'] };
    const mine = opts.mine ?? ['Police', 'FENZ', 'Search & Rescue'];
    const answer = (request: Seen): { status?: number; type: string; body: string } | undefined => {
        if (request.path.endsWith('/subscription')) {
            if (opts.owner === false) return { status: 404, type: 'text/plain', body: 'Mission subscription not found' };
            return { type: 'application/json', body: JSON.stringify({ version: '3', type: 'MissionSubscription', data: { clientUid: IDENTITY, role: { type: 'MISSION_OWNER' }, token: 'owner-token' } }) };
        }
        if (request.method === 'POST' && request.path.startsWith('/Marti/api/missions/')) {
            const wanted = request.query.getAll('group');
            if (wanted.some(g => !mine.includes(g))) return { status: 403, type: 'text/plain', body: 'Illegal attempt to set groupVector' };
            if (request.token === 'Bearer owner-token') state.groups = wanted;
            return { type: 'application/json', body: mission({ groups: state.groups }) };
        }
        return missionApi(request, { groups: state.groups });
    };
    return { state, answer };
}
test('POST: api/marti/excheck/template/:template/start - narrows the checklist to the channels asked for', async () => {
    try {
        const server = channelServer();
        const seen = tak((request) => {
            if (request.path.startsWith('/Marti/api/missions/')) return server.answer(request);
            return { body: fixture('checklist.xml') };
        });
        const res = await flight.fetch('/api/marti/excheck/template/tpl-1/start', {
            method: 'POST',
            auth: auth(),
            body: { name: 'Waimakariri cordon', description: '', channels: ['Police', 'Search & Rescue'] },
        }, true);
        // The Mission is looked up by its name and updated by its GUID, never by the checklist's UID taken for a GUID
        assert.ok(seen.some(r => r.method === 'GET' && r.path === `/Marti/api/missions/${CHECKLIST}`));
        assert.ok(seen.some(r => r.method === 'GET' && r.path === `/Marti/api/missions/guid/${MISSION_GUID}`));
        assert.ok(!seen.some(r => r.path === `/Marti/api/missions/guid/${CHECKLIST}`));
        assert.equal(res.body.details.name, 'Waimakariri cordon');
        const update = seen.find(r => r.method === 'POST' && r.path.startsWith('/Marti/api/missions/'));
        assert.ok(update, 'the Mission is updated');
        assert.deepEqual(update.query.getAll('group'), ['Police', 'Search & Rescue']);
        assert.equal(update.query.get('allowGroupChange'), 'true');
        assert.equal(update.query.get('tool'), 'ExCheck');
        // As the owner: the TAK Server ignores a change of the channels without the token of the owner's subscription
        assert.equal(update.token, 'Bearer owner-token');
        assert.deepEqual(server.state.groups, ['Police', 'Search & Rescue']);
        assert.ok(!seen.some(r => r.path.endsWith('/stop')), 'the checklist is not stopped');
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});
test('POST: api/marti/excheck/template/:template/start - stops the checklist when its channels cannot be set', async () => {
    try {
        const server = channelServer();
        const seen = tak((request) => {
            if (request.path.startsWith('/Marti/api/missions/')) return server.answer(request);
            return { body: fixture('checklist.xml') };
        });
        const res = await flight.fetch('/api/marti/excheck/template/tpl-1/start', {
            method: 'POST',
            auth: auth(),
            body: { name: 'Waimakariri cordon', description: '', channels: ['Not mine'] },
        }, false);
        assert.equal(res.status, 403);
        assert.ok(seen.some(r => r.method === 'POST' && r.path.endsWith('/stop')), 'the checklist is stopped again');
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});
test('POST: api/marti/excheck/template/:template/start - stops the checklist when the TAK Server answers 200 and leaves its channels alone', async () => {
    try {
        // The owner has no subscription, so there is no token: the server ignores the change and still says 200
        const server = channelServer({ owner: false });
        const seen = tak((request) => {
            if (request.path.startsWith('/Marti/api/missions/')) return server.answer(request);
            return { body: fixture('checklist.xml') };
        });
        const res = await flight.fetch('/api/marti/excheck/template/tpl-1/start', {
            method: 'POST',
            auth: auth(),
            body: { name: 'Waimakariri cordon', description: '', channels: ['Police'] },
        }, false);
        assert.equal(res.status, 403);
        assert.match(res.body.message, /owner/);
        assert.ok(seen.some(r => r.method === 'POST' && r.path.endsWith('/stop')), 'the checklist is stopped again');
        assert.ok(!seen.some(r => r.method === 'POST' && r.path.startsWith('/Marti/api/missions/')), 'no change was tried without a token');
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});
test('POST: api/marti/excheck/template/:template/start - leaves the channels alone without any', async () => {
    try {
        const seen = tak(() => ({ body: fixture('checklist.xml') }));
        await flight.fetch('/api/marti/excheck/template/tpl-1/start', {
            method: 'POST',
            auth: auth(),
            body: { name: 'Waimakariri cordon', description: '' },
        }, true);
        assert.ok(!seen.some(r => r.path.startsWith('/Marti/api/missions/')));
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});
test('GET & PUT: api/marti/excheck/checklist/:checklist/channels - reads and sets the channels of a checklist', async () => {
    try {
        const server = channelServer();
        const seen = tak((request) => server.answer(request));
        let res = await flight.fetch(`/api/marti/excheck/checklist/${CHECKLIST}/channels`, { method: 'GET', auth: auth() }, true);
        assert.deepEqual(res.body, { channels: ['Police', 'FENZ'] });
        assert.equal(seen[0].path, `/Marti/api/missions/${CHECKLIST}`);
        res = await flight.fetch(`/api/marti/excheck/checklist/${CHECKLIST}/channels`, {
            method: 'PUT',
            auth: auth(),
            body: { channels: ['Police'] },
        }, true);
        assert.deepEqual(res.body, { channels: ['Police'] });
        assert.deepEqual(seen.find(r => r.method === 'POST')?.query.getAll('group'), ['Police']);
        assert.equal(seen.find(r => r.method === 'POST')?.token, 'Bearer owner-token');
        const none = await flight.fetch(`/api/marti/excheck/checklist/${CHECKLIST}/channels`, {
            method: 'PUT',
            auth: auth(),
            body: { channels: [] },
        }, false);
        assert.equal(none.status, 400);
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});
test('PUT: api/marti/excheck/checklist/:checklist/channels - only the owner, and only to channels the user is in', async () => {
    try {
        // Not the owner: no subscription of the user's own, so no token, and nothing is changed
        let server = channelServer({ owner: false });
        let seen = tak((request) => server.answer(request));
        let res = await flight.fetch(`/api/marti/excheck/checklist/${CHECKLIST}/channels`, {
            method: 'PUT', auth: auth(), body: { channels: ['Police'] },
        }, false);
        assert.equal(res.status, 403);
        assert.match(res.body.message, /owner/);
        assert.ok(!seen.some(r => r.method === 'POST'), 'nothing is sent');
        assert.deepEqual(server.state.groups, ['Police', 'FENZ']);
        flight.tak.reset();

        // The owner, to a channel the owner is not in
        server = channelServer();
        seen = tak((request) => server.answer(request));
        res = await flight.fetch(`/api/marti/excheck/checklist/${CHECKLIST}/channels`, {
            method: 'PUT', auth: auth(), body: { channels: ['Not mine'] },
        }, false);
        assert.equal(res.status, 403);
        assert.deepEqual(server.state.groups, ['Police', 'FENZ']);
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});
test('GET: api/marti/excheck/datasync/:name - the GUID of a Data Sync and the checklists linked to it', async () => {
    try {
        const seen = tak((request) => missionApi(request, {
            name: 'Op Kauri',
            tool: 'public',
            externalData: [
                { id: CHECKLIST, tool: 'ExCheck', name: 'Waimakariri cordon' },
                { id: 'other-tool', tool: 'something', name: 'x' },
            ],
        }));
        const res = await flight.fetch('/api/marti/excheck/datasync/Op%20Kauri', { method: 'GET', auth: auth() }, true);
        assert.deepEqual(res.body, { guid: 'f3a1c2d4-0000-4000-8000-000000000001', name: 'Op Kauri', checklists: [CHECKLIST] });
        assert.equal(seen[0].path, '/Marti/api/missions/Op%20Kauri');
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});
test('POST: api/marti/excheck/checklist - the creator is the user whatever the body says', async () => {
    try {
        const seen = tak(() => ({ type: 'text/plain', body: 'new-checklist-uid' }));
        const checklist = parseChecklist(fixture('checklist.xml'));
        checklist.details.uid = '';
        checklist.details.creatorUid = 'ANDROID-someone-else';
        checklist.details.creatorCallsign = 'SOMEONE-ELSE';

        const res = await flight.fetch('/api/marti/excheck/checklist', {
            method: 'POST',
            auth: auth(),
            body: { checklist },
        }, true);

        assert.deepEqual(res.body, { uid: 'new-checklist-uid' });
        assert.equal(seen[0].contentType, 'application/xml');
        const sent = parseChecklist(seen[0].body);
        assert.equal(sent.details.creatorUid, IDENTITY);
        assert.notEqual(sent.details.creatorCallsign, 'SOMEONE-ELSE');
        assert.ok(sent.details.uid.length > 0, 'a UID is made for the checklist');
        assert.equal(sent.tasks.length, checklist.tasks.length);
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});

test('PUT & DELETE: api/marti/excheck/checklist/:checklist/mission/:mission - links and unlinks a Data Sync', async () => {
    try {
        const seen = tak(() => ({ body: '' }));

        let res = await flight.fetch(`/api/marti/excheck/checklist/${CHECKLIST}/mission/Op%20Kauri`, {
            method: 'PUT',
            auth: auth(),
            body: { password: 'secret' },
        }, true);
        assert.deepEqual(res.body, { status: 200, message: 'Checklist Linked' });
        assert.equal(seen[0].method, 'PUT');
        assert.equal(seen[0].path, `/Marti/api/excheck/checklist/${CHECKLIST}/mission/Op%20Kauri`);
        assert.equal(seen[0].query.get('password'), 'secret');

        res = await flight.fetch(`/api/marti/excheck/checklist/${CHECKLIST}/mission/Op%20Kauri`, { method: 'DELETE', auth: auth() }, true);
        assert.deepEqual(res.body, { status: 200, message: 'Checklist Unlinked' });
        assert.equal(seen[1].method, 'DELETE');
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});

test('GET: api/marti/excheck/template - lists templates from the templates mission', async () => {
    try {
        const seen = tak((request) => {
            if (request.path.startsWith('/Marti/api/excheck/template/')) return { body: '<checklist/>' };
            return { type: 'application/json', body: fixture('templates-mission.json') };
        });
        const res = await flight.fetch('/api/marti/excheck/template', { method: 'GET', auth: auth() }, true);
        assert.deepEqual(res.body.items.map((i: { uid: string }) => i.uid), ['t-cordon', 't-old', 't-bare']);
        assert.equal(res.body.total, 3);
        assert.equal(seen[0].path, '/Marti/api/missions/exchecktemplates');
        // Each template is asked for, to see that the user can open it
        assert.deepEqual(seen.filter(r => r.path.startsWith('/Marti/api/excheck/template/')).map(r => r.path.split('/').pop()).sort((a, b) => String(a).localeCompare(String(b))), ['t-bare', 't-cordon', 't-old']);
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});

test('GET: api/marti/excheck/template - leaves out a template the TAK Server will not open for the user', async () => {
    try {
        // As seen on a TAK Server 5.9: the list names a template to a user who is in none of its channels, who then gets a 500
        tak((request) => {
            if (request.path.endsWith('/t-old')) return { status: 500, type: 'text/html', body: '<html>error</html>' };
            if (request.path.endsWith('/t-bare')) return { status: 404, type: 'text/html', body: '<html>not found</html>' };
            if (request.path.startsWith('/Marti/api/excheck/template/')) return { body: '<checklist/>' };
            return { type: 'application/json', body: fixture('templates-mission.json') };
        });
        const res = await flight.fetch('/api/marti/excheck/template', { method: 'GET', auth: auth() }, true);
        assert.deepEqual(res.body.items.map((i: { uid: string }) => i.uid), ['t-cordon']);
        assert.equal(res.body.total, 1);
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
    try {
        // Anything else, such as a busy server, leaves the template in the list
        tak((request) => {
            if (request.path.endsWith('/t-old')) return { status: 503, type: 'text/html', body: '<html>busy</html>' };
            if (request.path.startsWith('/Marti/api/excheck/template/')) return { body: '<checklist/>' };
            return { type: 'application/json', body: fixture('templates-mission.json') };
        });
        const res = await flight.fetch('/api/marti/excheck/template', { method: 'GET', auth: auth() }, true);
        assert.deepEqual(res.body.items.map((i: { uid: string }) => i.uid), ['t-cordon', 't-old', 't-bare']);
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});
test('POST: api/marti/excheck/template/csv - sends the CSV to the TAK Server, and refuses one with no tasks', async () => {
    try {
        const seen = tak(() => ({ type: 'text/plain', body: 'new-template-uid' }));
        const csv = 'Task,Owner\nformat,type=ShortString\n,Close the road,Police\n';

        let res = await flight.fetch('/api/marti/excheck/template/csv', {
            method: 'POST',
            auth: auth(),
            body: { csv, name: 'Roads', description: 'Close roads' },
        }, true);
        assert.deepEqual(res.body, { uid: 'new-template-uid' });
        assert.equal(seen[0].contentType, 'text/csv');
        assert.equal(seen[0].body, csv);
        assert.equal(seen[0].query.get('name'), 'Roads');

        res = await flight.fetch('/api/marti/excheck/template/csv', {
            method: 'POST',
            auth: auth(),
            body: { csv: 'Task\nformat\n', name: 'Empty', description: '' },
        }, false);
        assert.equal(res.status, 400);
        assert.equal(seen.length, 1);
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});

test('POST: api/marti/excheck/template - stores the template for the channels asked for and adds it to the list of templates', async () => {
    try {
        const seen = tak((request) => {
            if (request.path === '/Marti/sync/upload') return { type: 'text/json', body: JSON.stringify({ Hash: 'abc123def456', Name: 'x' }) };
            return { type: 'application/json', body: '{}' };
        });
        const template = parseChecklist(fixture('checklist.xml'));
        template.details.uid = '';
        template.details.name = 'Cordon & Evacuation';
        template.details.description = 'Road closure, door-knock';
        template.tasks[0].uid = '';
        const res = await flight.fetch('/api/marti/excheck/template', {
            method: 'POST',
            auth: auth(),
            body: { template, channels: ['Police', 'Search & Rescue'] },
        }, true);
        assert.ok(res.body.uid.length > 0);

        // Not through the ExCheck API, which would make it visible to all of the user's channels
        assert.ok(!seen.some(r => r.path.startsWith('/Marti/api/excheck')));

        const upload = seen.find(r => r.path === '/Marti/sync/upload');
        assert.ok(upload, 'the file is uploaded');
        assert.equal(upload.method, 'POST');
        assert.equal(upload.contentType, 'application/xml');
        assert.deepEqual(upload.query.getAll('Groups'), ['Police', 'Search & Rescue']);
        assert.equal(upload.query.get('Tool'), 'ExCheck');
        assert.equal(upload.query.get('UID'), res.body.uid);
        assert.equal(upload.query.get('Name'), res.body.uid);
        assert.equal(upload.query.get('DownloadPath'), `${res.body.uid}.xml`);
        assert.equal(upload.query.get('MIMEType'), 'application/xml');
        assert.equal(upload.query.get('CreatorUid'), IDENTITY);
        assert.deepEqual(upload.query.getAll('Keywords').slice(0, 2), ['Cordon & Evacuation', 'Road closure, door-knock']);
        assert.equal(upload.query.getAll('Keywords').length, 3);

        // The XML is the template, as the ExCheck API would have stored it
        const stored = parseChecklist(upload.body);
        assert.equal(stored.details.uid, res.body.uid);
        assert.equal(stored.details.name, 'Cordon & Evacuation');
        assert.equal(stored.details.creatorUid, IDENTITY);
        assert.ok(stored.tasks.every(t => t.uid.length > 0), 'a task with no UID is given one');

        const attach = seen.find(r => r.path === '/Marti/api/missions/exchecktemplates/contents');
        assert.ok(attach, 'the file is added to the list of templates');
        assert.equal(attach.method, 'PUT');
        assert.equal(attach.query.get('creatorUid'), IDENTITY);
        assert.deepEqual(JSON.parse(attach.body), { hashes: ['abc123def456'] });
        assert.ok(!seen.some(r => r.method === 'DELETE'));
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});
test('POST: api/marti/excheck/template - removes the file again when it cannot be added to the list of templates', async () => {
    try {
        const seen = tak((request) => {
            if (request.path === '/Marti/sync/upload') return { type: 'text/json', body: JSON.stringify({ Hash: 'abc123def456' }) };
            if (request.path.startsWith('/Marti/api/missions/')) return { status: 403, type: 'text/plain', body: 'Illegal attempt' };
            return { type: 'text/plain', body: '' };
        });
        const template = parseChecklist(fixture('checklist.xml'));
        template.details.uid = '';
        const res = await flight.fetch('/api/marti/excheck/template', {
            method: 'POST',
            auth: auth(),
            body: { template, channels: ['Police'] },
        }, false);
        assert.equal(res.status, 403);
        const removed = seen.find(r => r.method === 'DELETE');
        assert.ok(removed, 'the file is removed');
        assert.equal(removed.path, '/Marti/api/files/abc123def456');
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});
test('POST: api/marti/excheck/template - refuses a name or channel the TAK Server upload would refuse, before it asks', async () => {
    try {
        const seen = tak(() => ({ body: '' }));
        const template = parseChecklist(fixture('checklist.xml'));
        template.details.uid = '';
        template.details.name = 'Bob\'s cordon';
        let res = await flight.fetch('/api/marti/excheck/template', { method: 'POST', auth: auth(), body: { template, channels: ['Police'] } }, false);
        assert.equal(res.status, 400);
        assert.match(res.body.message, /name "Bob's cordon" has characters/);
        template.details.name = 'Cordon';
        res = await flight.fetch('/api/marti/excheck/template', { method: 'POST', auth: auth(), body: { template, channels: ['Police; DROP'] } }, false);
        assert.equal(res.status, 400);
        assert.match(res.body.message, /channel/);
        res = await flight.fetch('/api/marti/excheck/template', { method: 'POST', auth: auth(), body: { template, channels: ['A,B'] } }, false);
        assert.equal(res.status, 400);
        assert.equal(seen.length, 0, 'nothing is asked of the TAK Server');
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});
test('POST & DELETE: api/marti/excheck/template - creates and deletes a template', async () => {
    try {
        const seen = tak(() => ({ type: 'text/plain', body: 'new-template-uid' }));
        const template = parseChecklist(fixture('checklist.xml'));
        template.details.uid = '';
        template.details.creatorUid = 'ANDROID-someone-else';
        template.details.creatorCallsign = 'SOMEONE-ELSE';

        let res = await flight.fetch('/api/marti/excheck/template', {
            method: 'POST',
            auth: auth(),
            body: { template },
        }, true);
        assert.deepEqual(res.body, { uid: 'new-template-uid' });
        assert.equal(seen[0].contentType, 'application/xml');
        const sent = parseChecklist(seen[0].body);
        assert.ok(sent.details.uid.length > 0);
        // Who made the template is the user, whatever the request says
        assert.equal(sent.details.creatorUid, IDENTITY);
        assert.notEqual(sent.details.creatorCallsign, 'SOMEONE-ELSE');

        res = await flight.fetch('/api/marti/excheck/template/new-template-uid', { method: 'DELETE', auth: auth() }, true);
        assert.deepEqual(res.body, { status: 200, message: 'Template Deleted' });
        assert.equal(seen[1].method, 'DELETE');
        assert.equal(seen[1].path, '/Marti/api/excheck/template/new-template-uid');
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});

/** A mock TAK Server that stores templates in chosen channels: the file upload, the list of templates and the ExCheck template calls */
function templateServer(opts: { uploadStatus?: number; hide?: string[] } = {}) {
    const files: Array<{ uid: string; channels: string[] }> = [];
    const seen = tak((request) => {
        if (request.path === '/Marti/sync/upload') {
            if (opts.uploadStatus) return { status: opts.uploadStatus, type: 'text/html', body: '<html>error</html>' };
            files.push({ uid: request.query.get('UID') ?? '', channels: request.query.getAll('Groups') });
            return { type: 'text/json', body: JSON.stringify({ Hash: 'abc123def456' }) };
        }
        if (request.path === '/Marti/api/missions/exchecktemplates/contents') return { type: 'application/json', body: '{}' };
        if (request.method === 'POST' && request.path === '/Marti/api/excheck/template') return { type: 'text/plain', body: 'first-uid' };
        if (request.path.startsWith('/Marti/api/excheck/template/')) {
            const uid = request.path.split('/').pop() ?? '';
            if (opts.hide?.includes(uid)) return { status: 500, type: 'text/html', body: '<html>error</html>' };
            return { body: fixture('checklist.xml') };
        }
        return undefined;
    });
    return { files, seen };
}
function plainTemplate() {
    const template = parseChecklist(fixture('checklist.xml'));
    template.details.uid = '';
    template.details.name = 'Cordon';
    template.details.description = 'Road closure';
    template.tasks[0].uid = '';
    return template;
}
test('POST, GET & DELETE: api/marti/excheck/template - the channels a template was stored in are kept, listed and given back', async () => {
    try {
        const server = templateServer();
        let res = await flight.fetch('/api/marti/excheck/template', {
            method: 'POST',
            auth: auth(),
            body: { template: plainTemplate(), channels: ['Police', 'Fire'] },
        }, true);
        const uid = res.body.uid;
        assert.ok(uid.length > 0);
        res = await flight.fetch(`/api/marti/excheck/template/${uid}/channels`, { method: 'GET', auth: auth() }, true);
        assert.deepEqual(res.body, { channels: ['Police', 'Fire'] });
        // The list says it for a template that was made here, and says nothing for the others
        flight.tak.reset();
        tak((request) => {
            if (request.path.startsWith('/Marti/api/excheck/template/')) return { body: '<checklist/>' };
            const mission = JSON.parse(fixture('templates-mission.json'));
            mission.data[0].contents[0].data.uid = uid;
            return { type: 'application/json', body: JSON.stringify(mission) };
        });
        res = await flight.fetch('/api/marti/excheck/template', { method: 'GET', auth: auth() }, true);
        const mine = res.body.items.find((i: { uid: string }) => i.uid === uid);
        assert.deepEqual(mine.channels, ['Police', 'Fire']);
        assert.ok(res.body.items.filter((i: { uid: string }) => i.uid !== uid).every((i: { channels?: string[] }) => i.channels === undefined));
        assert.equal(server.files.length, 1);
        // Deleting the template forgets them
        flight.tak.reset();
        tak(() => ({ type: 'text/plain', body: '' }));
        await flight.fetch(`/api/marti/excheck/template/${uid}`, { method: 'DELETE', auth: auth() }, true);
        flight.tak.reset();
        tak(() => ({ body: fixture('checklist.xml') }));
        res = await flight.fetch(`/api/marti/excheck/template/${uid}/channels`, { method: 'GET', auth: auth() }, true);
        assert.deepEqual(res.body, {});
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});
test('POST: api/marti/excheck/template - a template with no channels chosen keeps none, and a failed upload keeps none', async () => {
    try {
        tak(() => ({ type: 'text/plain', body: 'plain-uid' }));
        await flight.fetch('/api/marti/excheck/template', { method: 'POST', auth: auth(), body: { template: plainTemplate() } }, true);
        flight.tak.reset();
        tak(() => ({ body: fixture('checklist.xml') }));
        let res = await flight.fetch('/api/marti/excheck/template/plain-uid/channels', { method: 'GET', auth: auth() }, true);
        assert.deepEqual(res.body, {});
        flight.tak.reset();
        templateServer({ uploadStatus: 500 });
        res = await flight.fetch('/api/marti/excheck/template', {
            method: 'POST',
            auth: auth(),
            body: { template: { ...plainTemplate(), details: { ...plainTemplate().details, uid: 'failed-uid' } }, channels: ['Police'] },
        }, false);
        assert.ok(res.status >= 400);
        flight.tak.reset();
        tak(() => ({ body: fixture('checklist.xml') }));
        res = await flight.fetch('/api/marti/excheck/template/failed-uid/channels', { method: 'GET', auth: auth() }, true);
        assert.deepEqual(res.body, {});
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});
test('GET: api/marti/excheck/template/:template/channels - not given to a user the TAK Server will not open the template for', async () => {
    try {
        const server = templateServer();
        const made = await flight.fetch('/api/marti/excheck/template', {
            method: 'POST',
            auth: auth(),
            body: { template: { ...plainTemplate(), details: { ...plainTemplate().details, uid: 'secret-uid' } }, channels: ['Police'] },
        }, true);
        assert.equal(made.body.uid, 'secret-uid');
        flight.tak.reset();
        tak((request) => request.path.startsWith('/Marti/api/excheck/template/')
            ? { status: 500, type: 'text/html', body: '<html>error</html>' }
            : undefined);
        const res = await flight.fetch('/api/marti/excheck/template/secret-uid/channels', { method: 'GET', auth: auth() }, false);
        assert.ok(res.status >= 400);
        assert.ok(!JSON.stringify(res.body).includes('Police'));
        assert.equal(server.files.length, 1);
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});
test('POST: api/marti/excheck/template/csv - with channels it reads the CSV through the ExCheck API, stores it in the channels and deletes the first copy', async () => {
    try {
        const server = templateServer();
        const res = await flight.fetch('/api/marti/excheck/template/csv', {
            method: 'POST',
            auth: auth(),
            body: { csv: 'Task,Owner\nformat,type=ShortString\n,Close the road,Police\n', name: 'Roads', description: 'Close roads', channels: ['Police', 'Fire'] },
        }, true);
        const steps = server.seen.map(r => `${r.method} ${r.path}`);
        assert.deepEqual(steps, [
            'POST /Marti/api/excheck/template',
            'GET /Marti/api/excheck/template/first-uid',
            'POST /Marti/sync/upload',
            'PUT /Marti/api/missions/exchecktemplates/contents',
            'DELETE /Marti/api/excheck/template/first-uid',
        ]);
        assert.deepEqual(server.files[0].channels, ['Police', 'Fire']);
        // A new template, not the one the TAK Server read the CSV into, with the name that was asked for
        assert.notEqual(res.body.uid, 'first-uid');
        assert.equal(server.files[0].uid, res.body.uid);
        const stored = parseChecklist(server.seen[2].body);
        assert.equal(stored.details.uid, res.body.uid);
        assert.equal(stored.details.name, 'Roads');
        assert.equal(stored.details.description, 'Close roads');
        assert.equal(stored.details.creatorUid, IDENTITY);
        const kept = await flight.fetch(`/api/marti/excheck/template/${res.body.uid}/channels`, { method: 'GET', auth: auth() }, true);
        assert.deepEqual(kept.body, { channels: ['Police', 'Fire'] });
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});
test('POST: api/marti/excheck/template/csv - with channels it deletes the first copy when the template cannot be stored, and refuses a name the upload would refuse before making anything', async () => {
    try {
        const server = templateServer({ uploadStatus: 500 });
        const csv = 'Task,Owner\nformat,type=ShortString\n,Close the road,Police\n';
        let res = await flight.fetch('/api/marti/excheck/template/csv', {
            method: 'POST',
            auth: auth(),
            body: { csv, name: 'Roads', description: '', channels: ['Police'] },
        }, false);
        assert.ok(res.status >= 400);
        assert.equal(server.seen[server.seen.length - 1].method, 'DELETE');
        assert.equal(server.seen[server.seen.length - 1].path, '/Marti/api/excheck/template/first-uid');
        flight.tak.reset();
        const quiet = templateServer();
        res = await flight.fetch('/api/marti/excheck/template/csv', {
            method: 'POST',
            auth: auth(),
            body: { csv, name: "Roads; it's", description: '', channels: ['Police'] },
        }, false);
        assert.equal(res.status, 400);
        assert.equal(quiet.seen.length, 0);
    } catch (err) {
        assert.ifError(err);
    }
    flight.tak.reset();
});
flight.landing();
