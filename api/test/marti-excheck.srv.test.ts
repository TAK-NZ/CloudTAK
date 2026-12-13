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

type Seen = { method: string; path: string; query: URLSearchParams; contentType?: string; body: string };

/** Answer ExCheck requests on the mock TAK Server and record what arrived */
function tak(
    answer: (seen: Seen) => { status?: number; type?: string; body?: string } | undefined,
): Array<Seen> {
    const requests: Array<Seen> = [];

    flight.tak.mockMarti.unshift(async (request: IncomingMessage, response: ServerResponse) => {
        if (!request.method || !request.url) return false;
        const url = new URL(request.url, 'https://tak.example');
        if (!url.pathname.startsWith('/Marti/api/excheck') && !url.pathname.startsWith('/Marti/api/missions/exchecktemplates')) return false;

        const seen: Seen = {
            method: request.method,
            path: url.pathname,
            query: url.searchParams,
            contentType: request.headers['content-type'],
            body: (await stream2buffer(request)).toString(),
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
        const seen = tak(() => ({ type: 'application/json', body: fixture('templates-mission.json') }));

        const res = await flight.fetch('/api/marti/excheck/template', { method: 'GET', auth: auth() }, true);

        assert.deepEqual(res.body.items.map((i: { uid: string }) => i.uid), ['t-cordon', 't-old', 't-bare']);
        assert.equal(res.body.total, 3);
        assert.equal(seen[0].path, '/Marti/api/missions/exchecktemplates');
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

flight.landing();
