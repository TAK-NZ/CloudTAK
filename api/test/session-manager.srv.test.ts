import test from 'node:test';
import assert from 'node:assert';
import Flight from './flight.js';

const flight = new Flight();
flight.init({ takserver: true });
flight.takeoff();
flight.user();
flight.user({ admin: false });
flight.server('admin@example.com', 'password123');

const MANAGER_TOKEN = 'session-manager-test-token-1234567890';

type Login = { token: string; session: string };
type SessionList = { total: number; items: Array<Record<string, unknown> & { id: string }> };

async function call(bearer: string | undefined, method: string, url: string, status: number, body?: object): Promise<Record<string, unknown>> {
    const res = await flight.fetch(url, {
        method,
        ...(bearer ? { auth: { bearer } } : {}),
        body,
    }, false);
    assert.equal(res.status, status, `${method} ${url}: ${JSON.stringify(res.body)}`);
    return res.body as Record<string, unknown>;
}

async function login(username: string): Promise<Login> {
    return await call(flight.token.admin, 'POST', '/api/login', 200, { username, password: 'password123' }) as unknown as Login;
}

const LIST = '/api/session-manager/user/user@example.com/session';

test('session manager routes answer 403 until a token is configured', async () => {
    delete process.env.SESSION_MANAGER_TOKEN;
    await call(MANAGER_TOKEN, 'GET', LIST, 403);
    await call(MANAGER_TOKEN, 'DELETE', `${LIST}/00000000-0000-0000-0000-000000000000`, 403);
});

test('session manager routes accept only the session manager token', async () => {
    process.env.SESSION_MANAGER_TOKEN = MANAGER_TOKEN;
    await call(undefined, 'GET', LIST, 401);
    await call('not-the-token', 'GET', LIST, 401);
    // A System Administrator token is not the session manager token
    await call(flight.token.admin, 'GET', LIST, 401);
    await call(flight.token.admin, 'DELETE', `${LIST}/00000000-0000-0000-0000-000000000000`, 401);
});

test('the session manager token opens nothing but the session routes', async () => {
    process.env.SESSION_MANAGER_TOKEN = MANAGER_TOKEN;
    await call(MANAGER_TOKEN, 'GET', '/api/profile', 401);
    await call(MANAGER_TOKEN, 'GET', '/api/user/user@example.com/session', 401);
    await call(MANAGER_TOKEN, 'GET', '/api/user', 401);
});

let first: Login;
let second: Login;

test('GET: api/session-manager/user/:username/session lists the sessions of that user only', async () => {
    process.env.SESSION_MANAGER_TOKEN = MANAGER_TOKEN;
    first = await login('user@example.com');
    second = await login('user@example.com');
    await login('admin@example.com');

    const list = await call(MANAGER_TOKEN, 'GET', LIST, 200) as unknown as SessionList;
    assert.equal(list.total, 2);
    assert.deepEqual(list.items.map(item => item.id).sort(), [first.session, second.session].sort());

    for (const item of list.items) {
        assert.deepEqual(Object.keys(item).sort(), [
            'active', 'browser', 'created', 'device_type', 'id', 'ip', 'last_used', 'os', 'push', 'user_agent', 'username',
        ]);
        assert.equal(item.username, 'user@example.com');
        assert.equal(item.push, false);
    }
});

test('GET: api/session-manager/user/:username/session pages the list', async () => {
    const page = await call(MANAGER_TOKEN, 'GET', `${LIST}?limit=1&page=0`, 200) as unknown as SessionList;
    assert.equal(page.total, 2);
    assert.equal(page.items.length, 1);
});

test('the user name is case insensitive, as everywhere else', async () => {
    const list = await call(MANAGER_TOKEN, 'GET', '/api/session-manager/user/USER@Example.com/session', 200) as unknown as SessionList;
    assert.equal(list.total, 2);
});

test('DELETE: api/session-manager/user/:username/session/:session cannot end the session of another user', async () => {
    const other = await login('admin@example.com');
    await call(MANAGER_TOKEN, 'DELETE', `${LIST}/${other.session}`, 404);
    // The administrator's session is untouched
    await call(other.token, 'GET', '/api/profile', 200);
});

test('DELETE: api/session-manager/user/:username/session/:session ends the session and revokes its tokens', async () => {
    await call(first.token, 'GET', '/api/profile', 200);

    const res = await call(MANAGER_TOKEN, 'DELETE', `${LIST}/${first.session}`, 200);
    assert.equal(res.message, 'Session Terminated');

    await call(first.token, 'GET', '/api/profile', 401);
    // The other session of the same user still works
    await call(second.token, 'GET', '/api/profile', 200);

    const list = await call(MANAGER_TOKEN, 'GET', LIST, 200) as unknown as SessionList;
    assert.deepEqual(list.items.map(item => item.id), [second.session]);
});

test('DELETE: api/session-manager/user/:username/session/:session answers 404 for a session that is gone', async () => {
    await call(MANAGER_TOKEN, 'DELETE', `${LIST}/${first.session}`, 404);
});

test('the routes of a user are unchanged: a user still lists and ends their own sessions', async () => {
    const list = await call(second.token, 'GET', '/api/user/user@example.com/session', 200) as unknown as SessionList;
    assert.equal(list.total, 1);
    await call(second.token, 'DELETE', `/api/user/user@example.com/session/${second.session}`, 200);
    await call(second.token, 'GET', '/api/profile', 401);
});

test('cleanup', () => {
    delete process.env.SESSION_MANAGER_TOKEN;
});
