import test from 'node:test';
import assert from 'node:assert';
import Flight from './flight.js';

const flight = new Flight();

flight.init({ takserver: true });
flight.takeoff();
flight.user();

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
const ids: Record<string, string> = {};

type Item = { id: string, created: string, last_used: string };

async function list(query: string): Promise<{ total: number, items: Array<Item> }> {
    const res = await flight.fetch(`/api/user/admin@example.com/session?${query}`, {
        method: 'GET',
        auth: {
            bearer: flight.token.admin,
        },
    }, true);
    return res.body;
}

const names = (items: Array<Item>): Array<string> => {
    return items.map((item) => Object.keys(ids).find((name) => ids[name] === item.id) as string);
};

test('sessions are created, some used long after they were made', async () => {
    try {
        const add = async (name: string, created: number, refreshed: number | null): Promise<void> => {
            const session = await flight.config!.models.ProfileSession.generate({
                username: 'admin@example.com',
                created: ago(created),
                last_refreshed: refreshed === null ? null : ago(refreshed),
                ip: '127.0.0.1',
                refresh_expires: new Date(Date.now() + 10 * DAY).toISOString(),
            });
            ids[name] = session.id;
        };

        await add('old, used an hour ago', 30 * DAY, HOUR);
        await add('new, never refreshed', 2 * DAY, null);
        await add('mid, refreshed 10 days ago', 20 * DAY, 10 * DAY);
        await add('oldest, never refreshed', 40 * DAY, null);
        await add('new, refreshed 12 hours ago', DAY, 12 * HOUR);
    } catch (err) {
        assert.ifError(err);
    }
});

test('GET api/user/:username/session - sorts by creation, oldest first, by default as before', async () => {
    try {
        const res = await list('');
        assert.equal(res.total, 5);
        assert.deepEqual(names(res.items), [
            'oldest, never refreshed',
            'old, used an hour ago',
            'mid, refreshed 10 days ago',
            'new, never refreshed',
            'new, refreshed 12 hours ago',
        ]);
    } catch (err) {
        assert.ifError(err);
    }
});

test('GET api/user/:username/session - sort=last_used orders by the last use, newest first', async () => {
    try {
        const res = await list('sort=last_used&order=desc');
        assert.equal(res.total, 5);
        assert.deepEqual(names(res.items), [
            'old, used an hour ago',
            'new, refreshed 12 hours ago',
            'new, never refreshed',
            'mid, refreshed 10 days ago',
            'oldest, never refreshed',
        ]);
    } catch (err) {
        assert.ifError(err);
    }
});

test('GET api/user/:username/session - sort=last_used can be ascending', async () => {
    try {
        const res = await list('sort=last_used&order=asc');
        assert.deepEqual(names(res.items), [
            'oldest, never refreshed',
            'mid, refreshed 10 days ago',
            'new, never refreshed',
            'new, refreshed 12 hours ago',
            'old, used an hour ago',
        ]);
    } catch (err) {
        assert.ifError(err);
    }
});

test('GET api/user/:username/session - sort=last_used pages through the same order', async () => {
    try {
        const first = await list('sort=last_used&order=desc&limit=2&page=0');
        const second = await list('sort=last_used&order=desc&limit=2&page=1');
        const third = await list('sort=last_used&order=desc&limit=2&page=2');
        assert.equal(first.total, 5);
        assert.equal(second.total, 5);
        assert.deepEqual(names([...first.items, ...second.items, ...third.items]), [
            'old, used an hour ago',
            'new, refreshed 12 hours ago',
            'new, never refreshed',
            'mid, refreshed 10 days ago',
            'oldest, never refreshed',
        ]);
        assert.equal(third.items.length, 1);
    } catch (err) {
        assert.ifError(err);
    }
});

test('GET api/user/:username/session - last_used is when the session was last refreshed, or made', async () => {
    try {
        const res = await list('sort=created&order=desc');
        const byName = Object.fromEntries(names(res.items).map((name, i) => [name, res.items[i]]));

        // Compared as moments, the database and the JSON may print the same one differently
        const same = (a: string, b: string): boolean => new Date(a).getTime() === new Date(b).getTime();
        assert.ok(same(byName['new, never refreshed'].last_used, byName['new, never refreshed'].created));
        assert.ok(same(byName['oldest, never refreshed'].last_used, byName['oldest, never refreshed'].created));
        assert.ok(!same(byName['old, used an hour ago'].last_used, byName['old, used an hour ago'].created));
        assert.ok(new Date(byName['old, used an hour ago'].last_used).getTime() > Date.now() - 2 * HOUR);
    } catch (err) {
        assert.ifError(err);
    }
});

test('GET api/user/:username/session - an unknown sort is refused', async () => {
    try {
        const res = await flight.fetch('/api/user/admin@example.com/session?sort=nope', {
            method: 'GET',
            auth: {
                bearer: flight.token.admin,
            },
        }, false);
        assert.equal(res.status, 400);
    } catch (err) {
        assert.ifError(err);
    }
});

flight.landing();
