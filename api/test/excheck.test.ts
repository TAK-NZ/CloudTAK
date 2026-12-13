import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import Err from '@openaddresses/batch-error';
import type { TAKAPI } from '@tak-ps/node-tak';
import {
    buildChecklist,
    buildTask,
    escapeXML,
    parseActive,
    parseChecklist,
    parseTask,
    ExCheckXMLError,
} from '../stateless/lib/excheck/xml.js';
import { progressOf } from '../stateless/lib/excheck/progress.js';
import ExCheckClient, { templateItems } from '../stateless/lib/excheck/client.js';
import type { Checklist } from '../stateless/lib/excheck/types.js';

const fixture = (name: string) => fs.readFileSync(new URL(`./fixtures/excheck/${name}`, import.meta.url), 'utf8');

test('xml: parses a checklist the way the TAK Server writes it', () => {
    const checklist = parseChecklist(fixture('checklist.xml'));

    assert.deepEqual(checklist.details, {
        uid: '8d2f4c1e-7b0a-4f0e-9a52-0b1c4f6a1111',
        name: 'Waimakariri cordon',
        description: 'Rakaia bridge & Kaiapoi zones',
        startTime: '2026-12-12T09:40:00.000Z',
        templateName: 'Cordon and Evacuation',
        creatorUid: 'ANDROID-CloudTAK-alex@example.nz',
        creatorCallsign: 'ALEX-IC',
        missions: ['Op Kauri'],
    });

    assert.equal(checklist.columns.length, 3);
    assert.deepEqual(checklist.columns[1], {
        name: 'Owner',
        type: 'List',
        width: 120,
        bgColor: '#ffffff',
        textColor: '#000000',
        editable: true,
        items: ['Police', 'NZTA', 'IC'],
    });
    assert.equal(checklist.columns[0].editable, false);

    assert.equal(checklist.tasks.length, 5);
    const heading = checklist.tasks[0];
    assert.equal(heading.lineBreak, true);
    assert.equal(heading.lineBreakText, 'Phase 1: Cordon');
    // A blank value is a single space on the wire
    assert.deepEqual(heading.values, ['Phase 1: Cordon', '', '']);

    const done = checklist.tasks[1];
    assert.equal(done.status, 'Complete');
    assert.equal(done.completeBy, 'SAM');
    assert.equal(done.notes, 'Cones & tape placed <both sides>');
    assert.equal(done.dueDTG, '2026-12-12T09:55:00.000Z');
    assert.equal(done.dueRelativeTime, 'T+00:15');
    assert.equal(done.bgColor, '');
    // The server writes a single space for blank notes, which is no notes
    assert.equal(checklist.tasks[2].notes, undefined);
    assert.equal(checklist.tasks[3].status, 'Late');
    assert.equal(checklist.tasks[4].status, 'Complete (late)');
});

test('xml: a checklist survives being built and read again', () => {
    const checklist = parseChecklist(fixture('checklist.xml'));
    assert.deepEqual(parseChecklist(buildChecklist(checklist)), checklist);
});

test('xml: elements are written in the order of the TAK Server classes', () => {
    const xml = buildChecklist(parseChecklist(fixture('checklist.xml')));

    const order = (names: Array<string>, from = 0) => {
        let at = from;
        for (const name of names) {
            const found = xml.indexOf(`<${name}>`, at);
            assert.ok(found >= at, `<${name}> should follow the element before it`);
            at = found;
        }
    };

    order(['checklistDetails', 'checklistColumns', 'checklistTasks']);
    order(['name', 'uid', 'description', 'startTime', 'templateName', 'creatorUid', 'creatorCallsign', 'missions']);
    order(['columnName', 'columnType', 'columnWidth', 'columnBgColor', 'columnTextColor', 'columnEditable', 'columnItems']);

    const task = buildTask(parseChecklist(fixture('checklist.xml')).tasks[1]);
    const taskOrder = ['lineBreak', 'bgColor', 'number', 'uid', 'value', 'status', 'completeBy', 'completeDTG', 'notes', 'dueRelativeTime', 'dueDTG'];
    let at = 0;
    for (const name of taskOrder) {
        const found = task.indexOf(`<${name}>`, at);
        assert.ok(found >= at, `<${name}> should follow the element before it`);
        at = found;
    }
    assert.ok(task.startsWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'));
});

test('xml: blank values are written as a space and tasks without a status carry none', () => {
    const xml = buildTask({
        uid: 'u1',
        number: 3,
        lineBreak: false,
        bgColor: '',
        values: ['Do it', '', 'T+00:10'],
    });

    assert.ok(xml.includes('<value> </value>'));
    assert.ok(!xml.includes('<status>'));
    assert.ok(!xml.includes('<notes>'));
    assert.deepEqual(parseTask(xml).values, ['Do it', '', 'T+00:10']);
});

test('xml: markup in text is escaped and control characters are dropped', () => {
    const notes = 'a & b <c> "d" \'e\' \u0007 end';
    const xml = buildTask({ uid: 'u1', number: 0, lineBreak: false, bgColor: '', values: ['x'], notes });

    assert.ok(xml.includes('a &amp; b &lt;c&gt; &quot;d&quot; \'e\'  end'));
    assert.ok(!xml.includes('\u0007'));
    assert.equal(parseTask(xml).notes, 'a & b <c> "d" \'e\'  end');
    assert.equal(escapeXML('<&>'), '&lt;&amp;&gt;');
});

test('xml: reads text in CDATA and multi-byte text', () => {
    const task = parseTask('<checklistTask><uid>u1</uid><value><![CDATA[a < b]]></value><value>Kāinga 🏠</value></checklistTask>');
    assert.deepEqual(task.values, ['a < b', 'Kāinga 🏠']);
});

test('xml: a status that is not one of the four is left out, a custom status is kept', () => {
    const task = parseTask(fixture('task.xml'));
    assert.equal(task.status, undefined);
    assert.equal(task.customStatus, 'On hold');
    assert.deepEqual(task.values, ['Door-knock zone A', 'IC', 'T+00:30']);
});

test('xml: reads the list of active checklists', () => {
    const items = parseActive(fixture('active.xml'));

    assert.equal(items.length, 2);
    assert.equal(items[0].name, 'Waimakariri cordon');
    assert.equal(items[0].creatorCallsign, 'ALEX-IC');
    assert.deepEqual(items[0].missions, []);
    assert.equal(items[1].description, '');
    assert.equal(parseActive('<checklists></checklists>').length, 0);
});

test('xml: refuses documents that are not what was asked for', () => {
    assert.throws(() => parseChecklist('<checklists/>'), ExCheckXMLError);
    assert.throws(() => parseTask('<checklist/>'), ExCheckXMLError);
    assert.throws(() => parseActive('<checklist/>'), ExCheckXMLError);
    assert.throws(() => parseChecklist(''), ExCheckXMLError);
    assert.throws(() => parseChecklist('<checklist><checklistDetails>'), ExCheckXMLError);
    assert.throws(() => parseChecklist('<html><body>Server Error</body></html>'), ExCheckXMLError);
});

test('xml: an entity declared in the document is not expanded', () => {
    const xml = '<?xml version="1.0"?><!DOCTYPE c [<!ENTITY secret SYSTEM "file:///etc/hostname">]>'
        + '<checklistTask><uid>u1</uid><value>&secret;</value></checklistTask>';

    let task;
    try {
        task = parseTask(xml);
    } catch (err) {
        assert.ok(err instanceof ExCheckXMLError);
        return;
    }
    assert.ok(!task.values.join('').includes('/'), 'the file must not be read');
});

test('progress: counts tasks, done and overdue without heading rows', () => {
    const checklist = parseChecklist(fixture('checklist.xml'));

    // 2 done (Complete, Complete (late)), the pending one is due 10:10 and the Late one has no due time
    const early = progressOf(checklist, new Date('2026-12-12T10:00:00.000Z'));
    assert.deepEqual({ total: early.total, done: early.done, overdue: early.overdue }, { total: 4, done: 2, overdue: 1 });
    assert.equal(early.uid, '8d2f4c1e-7b0a-4f0e-9a52-0b1c4f6a1111');
    assert.equal(early.name, 'Waimakariri cordon');
    assert.equal(early.read, '2026-12-12T10:00:00.000Z');

    const late = progressOf(checklist, new Date('2026-12-12T10:30:00.000Z'));
    assert.equal(late.overdue, 2);
});

test('progress: names the Data Sync the checklist says it is linked to', () => {
    const checklist = parseChecklist(fixture('checklist.xml'));
    checklist.details.missions = ['Op Kauri', 'Op Other'];
    const progress = progressOf(checklist);
    assert.deepEqual(progress.missions, ['Op Kauri', 'Op Other']);
    // A copy, so a caller cannot change the checklist through it
    progress.missions.push('x');
    assert.equal(checklist.details.missions.length, 2);
});
test('progress: a checklist with no tasks has nothing done or overdue', () => {
    const empty: Checklist = { details: parseChecklist(fixture('checklist.xml')).details, columns: [], tasks: [] };
    const progress = progressOf(empty);
    assert.deepEqual({ total: progress.total, done: progress.done, overdue: progress.overdue }, { total: 0, done: 0, overdue: 0 });
});

test('templates: the newest entry of each UID counts and the list is newest first', () => {
    const items = templateItems(JSON.parse(fixture('templates-mission.json')));

    assert.deepEqual(items.map(i => i.uid), ['t-cordon', 't-old', 't-bare']);
    assert.equal(items[0].description, 'Road closure, door-knock and welfare handover');
    assert.equal(items[0].creator, 'ALEX-IC');
    assert.equal(items[0].created, '2026-12-08T09:00:00.000Z');
    // Without keywords the name falls back to the stored name, and the creator to the submitter
    assert.equal(items[2].name, 't-bare.xml');
    assert.equal(items[2].creator, 'jo');
});

test('templates: an answer that is not a mission gives an empty list', () => {
    assert.deepEqual(templateItems(null), []);
    assert.deepEqual(templateItems({}), []);
    assert.deepEqual(templateItems({ data: [] }), []);
    assert.deepEqual(templateItems({ data: [{}] }), []);
});

type Seen = { url: URL; method?: string; headers?: Record<string, string>; body?: string };

/**
 * A TAKAPI whose raw responses have the shape of a certificate login's: `status`, `headers` and `text()`,
 * with no `ok`. The answer is given as a fetch Response for convenience
 */
function fakeAPI(answer: (seen: Seen) => Response | Promise<Response>): { api: TAKAPI; seen: Array<Seen> } {
    const seen: Array<Seen> = [];
    const api = {
        url: new URL('https://tak.example:8443'),
        fetch: async (url: URL, opts: { method?: string; headers?: Record<string, string>; body?: string }) => {
            const one = { url, method: opts.method, headers: opts.headers, body: opts.body };
            seen.push(one);
            const res = await answer(one);
            return {
                status: res.status,
                headers: new Map(res.headers),
                text: async () => await res.text(),
            };
        },
    } as unknown as TAKAPI;
    return { api, seen };
}

const IDENTITY = { clientUid: 'ANDROID-CloudTAK-alex@example.nz', callsign: 'ALEX-IC' };

test('client: lists active checklists with the identity of the user', async () => {
    const { api, seen } = fakeAPI(() => new Response(fixture('active.xml'), { headers: { 'Content-Type': 'application/xml' } }));
    const items = await new ExCheckClient(api, IDENTITY).active();

    assert.equal(items.length, 2);
    assert.equal(seen[0].url.pathname, '/Marti/api/excheck/checklist/active');
    assert.equal(seen[0].url.searchParams.get('clientUid'), 'ANDROID-CloudTAK-alex@example.nz');
    assert.equal(seen[0].method, 'GET');
});

test('client: starts a checklist from a template', async () => {
    const { api, seen } = fakeAPI(() => new Response(fixture('checklist.xml')));
    const checklist = await new ExCheckClient(api, IDENTITY).start('tpl 1', {
        name: 'Waimakariri cordon',
        description: 'Rakaia & Kaiapoi',
        startTime: '2026-12-12T09:40:00.000Z',
        defaultRole: 'MISSION_SUBSCRIBER',
    });

    assert.equal(checklist.details.name, 'Waimakariri cordon');
    assert.equal(seen[0].method, 'POST');
    assert.equal(seen[0].url.pathname, '/Marti/api/excheck/tpl%201/start');
    assert.equal(seen[0].url.searchParams.get('callsign'), 'ALEX-IC');
    assert.equal(seen[0].url.searchParams.get('name'), 'Waimakariri cordon');
    assert.equal(seen[0].url.searchParams.get('description'), 'Rakaia & Kaiapoi');
    assert.equal(seen[0].url.searchParams.get('startTime'), '2026-12-12T09:40:00.000Z');
    assert.equal(seen[0].url.searchParams.get('defaultRole'), 'MISSION_SUBSCRIBER');
});

test('client: puts a task as XML and tells a new task from a replaced one', async () => {
    let status = 201;
    const { api, seen } = fakeAPI(() => new Response('', { status }));
    const client = new ExCheckClient(api, IDENTITY);
    const task = parseChecklist(fixture('checklist.xml')).tasks[1];

    assert.deepEqual(await client.putTask('c1', task), { created: true });
    status = 200;
    assert.deepEqual(await client.putTask('c1', task), { created: false });

    assert.equal(seen[0].method, 'PUT');
    assert.equal(seen[0].url.pathname, `/Marti/api/excheck/checklist/c1/task/${task.uid}`);
    assert.equal(seen[0].headers?.['Content-Type'], 'application/xml');
    assert.deepEqual(parseTask(seen[0].body || ''), task);
});

test('client: links and unlinks a checklist with the Data Sync name encoded', async () => {
    const { api, seen } = fakeAPI(() => new Response(''));
    const client = new ExCheckClient(api, IDENTITY);

    await client.link('c1', 'Op Kauri/North', 's3cret');
    await client.unlink('c1', 'Op Kauri/North');

    assert.equal(seen[0].method, 'PUT');
    assert.equal(seen[0].url.pathname, '/Marti/api/excheck/checklist/c1/mission/Op%20Kauri%2FNorth');
    assert.equal(seen[0].url.searchParams.get('password'), 's3cret');
    assert.equal(seen[1].method, 'DELETE');
    assert.equal(seen[1].url.searchParams.get('password'), null);
});

test('client: creates templates from XML and from CSV', async () => {
    const { api, seen } = fakeAPI(() => new Response('new-template-uid\n'));
    const client = new ExCheckClient(api, IDENTITY);

    assert.equal(await client.createTemplate(parseChecklist(fixture('checklist.xml'))), 'new-template-uid');
    assert.equal(seen[0].headers?.['Content-Type'], 'application/xml');
    assert.equal(seen[0].url.searchParams.get('callsign'), 'ALEX-IC');

    const csv = 'Task,Owner\r\nformat,type=ShortString\r\n,Close the road,Police\r\n';
    assert.equal(await client.createTemplateFromCSV(csv, { name: 'Roads', description: 'Close roads' }), 'new-template-uid');
    assert.equal(seen[1].headers?.['Content-Type'], 'text/csv');
    assert.equal(seen[1].body, csv);
    assert.equal(seen[1].url.searchParams.get('name'), 'Roads');
    assert.equal(seen[1].url.searchParams.get('description'), 'Close roads');
});

test('client: a CSV without tasks is refused before it reaches the TAK Server', async () => {
    const { api, seen } = fakeAPI(() => new Response('x'));
    const client = new ExCheckClient(api, IDENTITY);

    await assert.rejects(
        client.createTemplateFromCSV('Task\nformat\n\n\n', { name: 'Empty', description: '' }),
        (err: Err) => err.status === 400,
    );
    assert.equal(seen.length, 0);
});

test('client: reads the templates from the templates mission', async () => {
    const { api, seen } = fakeAPI(() => new Response(fixture('templates-mission.json')));
    const items = await new ExCheckClient(api, IDENTITY).templates();

    assert.equal(seen[0].url.pathname, '/Marti/api/missions/exchecktemplates');
    assert.equal(items[0].uid, 't-cordon');
});

test('client: TAK Server failures become short errors without the server page', async () => {
    const page = '<html><body><pre>java.lang.NullPointerException at com.bbn.marti</pre></body></html>';
    const cases: Array<[number, number]> = [[404, 404], [400, 400], [401, 403], [403, 403], [500, 502], [503, 502]];

    for (const [from, to] of cases) {
        const { api } = fakeAPI(() => new Response(page, { status: from }));
        await assert.rejects(
            new ExCheckClient(api, IDENTITY).checklist('c1'),
            (err: Err) => {
                assert.equal(err.status, to, `a ${from} from the TAK Server`);
                assert.ok(!String(err.message).includes('NullPointer'));
                assert.ok(!String(err.message).includes('<html'));
                return true;
            },
        );
    }
});

test('client: an answer that is not XML is a bad gateway', async () => {
    const { api } = fakeAPI(() => new Response('<html><body>Login</body></html>'));

    await assert.rejects(
        new ExCheckClient(api, IDENTITY).checklist('c1'),
        (err: Err) => err.status === 502,
    );
});
