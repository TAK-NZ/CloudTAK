import test from 'node:test';
import assert from 'node:assert';
import { StreamFilter, describeFeature, REFRESH_CAP_MS, MAX_ENTRIES } from '../stateful/lib/stream-filter.js';
function feat(id: string, over: Record<string, unknown> = {}, geometry: unknown = { type: 'Point', coordinates: [174.7, -41.3] }) {
    return {
        id,
        type: 'Feature',
        properties: {
            callsign: id,
            type: 'a-f-S',
            how: 'm-g',
            time: '2026-01-01T00:00:00.000Z',
            start: '2026-01-01T00:00:00.000Z',
            stale: '2026-01-01T00:05:00.000Z',
            flow: { A: '2026-01-01T00:00:00.100Z' },
            ...over,
        },
        geometry,
    };
}
function clock(start = 1_000_000) {
    let now = start;
    return { now: () => now, advance: (ms: number) => { now += ms; } };
}
test('stream filter: the first message of an entity is always sent', () => {
    const f = new StreamFilter(clock().now);
    assert.equal(f.pass(describeFeature(feat('a'))), true);
    assert.equal(f.pass(describeFeature(feat('b'))), true);
});
test('stream filter: a repeat that differs only in time, start, stale and flow is held back', () => {
    const c = clock();
    const f = new StreamFilter(c.now);
    assert.equal(f.pass(describeFeature(feat('a'))), true);
    c.advance(5_000);
    const repeat = feat('a', { time: '2026-01-01T00:00:05.000Z', start: '2026-01-01T00:00:05.000Z', stale: '2026-01-01T00:05:05.000Z', flow: { B: 'x' } });
    assert.equal(f.pass(describeFeature(repeat)), false);
});
test('stream filter: anything that changed is sent at once', () => {
    const c = clock();
    const f = new StreamFilter(c.now);
    f.pass(describeFeature(feat('a')));
    c.advance(1_000);
    assert.equal(f.pass(describeFeature(feat('a', {}, { type: 'Point', coordinates: [174.7001, -41.3] }))), true, 'moved');
    c.advance(1_000);
    assert.equal(f.pass(describeFeature(feat('a', { remarks: 'new text' }, { type: 'Point', coordinates: [174.7001, -41.3] }))), true, 'remarks');
    c.advance(1_000);
    assert.equal(f.pass(describeFeature(feat('a', { remarks: 'new text', callsign: 'renamed' }, { type: 'Point', coordinates: [174.7001, -41.3] }))), true, 'callsign');
});
test('stream filter: an unchanged entity is refreshed before the client copy goes stale', () => {
    const c = clock();
    const f = new StreamFilter(c.now);
    // 20 s lifetime: refresh at 10 s
    const short = { start: '2026-01-01T00:00:00.000Z', stale: '2026-01-01T00:00:20.000Z' };
    assert.equal(f.pass(describeFeature(feat('a', short))), true);
    c.advance(9_999);
    assert.equal(f.pass(describeFeature(feat('a', short))), false);
    c.advance(1);
    assert.equal(f.pass(describeFeature(feat('a', short))), true);
    // and the clock for the next refresh starts again from there
    c.advance(5_000);
    assert.equal(f.pass(describeFeature(feat('a', short))), false);
});
test('stream filter: a long lifetime is refreshed at the cap', () => {
    const c = clock();
    const f = new StreamFilter(c.now);
    const archived = { start: '2026-01-01T00:00:00.000Z', stale: '2027-01-01T00:00:00.000Z' };
    assert.equal(f.pass(describeFeature(feat('a', archived))), true);
    c.advance(REFRESH_CAP_MS - 1);
    assert.equal(f.pass(describeFeature(feat('a', archived))), false);
    c.advance(1);
    assert.equal(f.pass(describeFeature(feat('a', archived))), true);
});
test('stream filter: tasks, file transfers, alerts, casualty requests and chat are never held back', () => {
    const c = clock();
    const f = new StreamFilter(c.now);
    for (const type of ['t-x-m-c', 'b-f-t-r', 'b-a-o-tbl', 'b-r-f-h-c']) {
        assert.equal(describeFeature(feat('x', { type })), null, type);
        assert.equal(f.pass(describeFeature(feat('x', { type }))), true);
        assert.equal(f.pass(describeFeature(feat('x', { type }))), true);
    }
    assert.equal(describeFeature(feat('chat', { chat: { messageId: '1' } })), null);
});
test('stream filter: a message without a usable lifetime is always sent', () => {
    for (const over of [{ stale: undefined }, { start: 'nonsense' }, { stale: '2025-12-31T00:00:00.000Z' }]) {
        assert.equal(describeFeature(feat('a', over)), null);
    }
});
test('stream filter: entities are told apart by id', () => {
    const c = clock();
    const f = new StreamFilter(c.now);
    assert.equal(f.pass(describeFeature(feat('a'))), true);
    assert.equal(f.pass(describeFeature(feat('b'))), true);
    assert.equal(f.pass(describeFeature(feat('a'))), false);
    assert.equal(f.pass(describeFeature(feat('b'))), false);
});
test('stream filter: clear() makes the next message of every entity go out', () => {
    const c = clock();
    const f = new StreamFilter(c.now);
    f.pass(describeFeature(feat('a')));
    assert.equal(f.pass(describeFeature(feat('a'))), false);
    f.clear();
    assert.equal(f.size, 0);
    assert.equal(f.pass(describeFeature(feat('a'))), true);
});
test('stream filter: remembers at most MAX_ENTRIES entities and forgets the oldest first', () => {
    const c = clock();
    const f = new StreamFilter(c.now);
    for (let i = 0; i < MAX_ENTRIES + 5; i++) f.pass(describeFeature(feat(`e${i}`)));
    assert.equal(f.size, MAX_ENTRIES);
    // forgotten, so it is simply sent again
    assert.equal(f.pass(describeFeature(feat('e0'))), true);
    // still remembered
    assert.equal(f.pass(describeFeature(feat(`e${MAX_ENTRIES + 4}`))), false);
});
test('web socket client: low-data and stream:reset messages switch the filter', async () => {
    const { EventEmitter } = await import('node:events');
    const { ConnectionWebSocket } = await import('../stateful/lib/connection-web.js');
    const ws = Object.assign(new EventEmitter(), { send: () => undefined, close: () => undefined });
    const web = new ConnectionWebSocket(ws as never, 'geojson', undefined, {} as never, 'session');
    const say = async (msg: object) => {
        ws.emit('message', Buffer.from(JSON.stringify(msg)));
        await new Promise((resolve) => setImmediate(resolve));
    };
    assert.equal(web.filter, undefined);
    await say({ type: 'low-data', on: true });
    assert.ok(web.filter);
    web.filter.pass(describeFeature(feat('a')));
    assert.equal(web.filter.size, 1);
    await say({ type: 'stream:reset' });
    assert.equal(web.filter?.size, 0);
    await say({ type: 'low-data', on: false });
    assert.equal(web.filter, undefined);
    // a client that never said anything is not filtered, and a reset is harmless
    await say({ type: 'stream:reset' });
    assert.equal(web.filter, undefined);
});
