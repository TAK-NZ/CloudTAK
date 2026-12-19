import test from 'node:test';
import assert from 'node:assert';
import jwt from 'jsonwebtoken';
import { sql } from 'drizzle-orm';
import { ProfileSession } from '../common/schema.js';
import Flight from './flight.js';

const flight = new Flight();

flight.init({ takserver: true });
flight.takeoff();
flight.user();
flight.user({ username: 'user', admin: false });
flight.server('admin@example.com', 'password123');

const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const ANDROID_APP = 'Mozilla/5.0 (Linux; Android 16; Pixel 9 Build/BP2A.250605.031.A3; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/157.0.0.0 Mobile Safari/537.36';
const SCRIPT = 'curl/8.5.0';

function lifetime(token: string): number {
    const decoded = jwt.decode(token) as { iat: number; exp: number };
    return decoded.exp - decoded.iat;
}

async function login(userAgent: string) {
    const res = await flight.fetch('/api/login', {
        method: 'POST',
        headers: { 'User-Agent': userAgent },
        body: { username: 'user@example.com', password: 'password123' },
    }, true);
    return res.body as { token: string; refresh: string; session: string };
}

async function setWebHours(hours: number) {
    await flight.fetch('/api/config', {
        method: 'PUT',
        auth: { bearer: flight.token.admin },
        body: { 'login::web::expiry': hours },
    }, true);
}

/** Make a session look like it started this many hours ago */
async function age(session: string, hours: number) {
    await flight.config!.pg.execute(sql`
        UPDATE profile_sessions SET created = Now() - make_interval(hours => ${hours}) WHERE id = ${session}
    `);
}

async function exists(session: string): Promise<boolean> {
    const rows = await flight.config!.pg.select({ id: ProfileSession.id })
        .from(ProfileSession)
        .where(sql`${ProfileSession.id} = ${session}`);
    return rows.length === 1;
}

async function refreshExpiresInHours(session: string): Promise<number> {
    const [row] = await flight.config!.pg
        .select({ hours: sql<number>`EXTRACT(EPOCH FROM (${ProfileSession.refresh_expires} - Now())) / 3600` })
        .from(ProfileSession)
        .where(sql`${ProfileSession.id} = ${session}`);
    return Number(row.hours);
}

test('POST: api/login - a browser session is limited to 16 hours unless login::web::expiry is set', async () => {
    try {
        const res = await login(BROWSER);
        assert.equal(lifetime(res.token), 16 * 3600);
        assert.ok(await refreshExpiresInHours(res.session) <= 16);
    } catch (err) {
        assert.ifError(err);
    }
});

test('PUT: api/config - login::web::expiry cannot be negative', async () => {
    try {
        const res = await flight.fetch('/api/config', {
            method: 'PUT',
            auth: { bearer: flight.token.admin },
            body: { 'login::web::expiry': -1 },
        }, false);
        assert.equal(res.status, 400);
    } catch (err) {
        assert.ifError(err);
    }
});

test('POST: api/login - a browser session is limited, the app and a script are not', async () => {
    try {
        await setWebHours(16);

        const browser = await login(BROWSER);
        assert.equal(lifetime(browser.token), 16 * 3600);
        assert.ok(await refreshExpiresInHours(browser.session) <= 16);
        assert.ok(await refreshExpiresInHours(browser.session) > 15.9);

        const app = await login(ANDROID_APP);
        assert.equal(lifetime(app.token), 192 * 3600);
        assert.ok(await refreshExpiresInHours(app.session) > 719);

        const script = await login(SCRIPT);
        assert.equal(lifetime(script.token), 192 * 3600);
    } catch (err) {
        assert.ifError(err);
    }
});

test('POST: api/login/refresh - a browser token never runs past the limit', async () => {
    try {
        await setWebHours(16);
        const browser = await login(BROWSER);
        await age(browser.session, 10);

        const res = await flight.fetch('/api/login/refresh', {
            method: 'POST',
            body: { refresh: browser.refresh },
        }, true);
        assert.equal(res.status, 200);

        // 6 hours are left of the 16
        const left = lifetime(res.body.token) / 3600;
        assert.ok(left > 5.9 && left <= 6, `token lifetime was ${left} hours`);
        const refreshLeft = await refreshExpiresInHours(browser.session);
        assert.ok(refreshLeft > 5.9 && refreshLeft <= 6, `refresh window was ${refreshLeft} hours`);
    } catch (err) {
        assert.ifError(err);
    }
});

test('POST: api/login/refresh - a browser session past the limit cannot be refreshed and is removed', async () => {
    try {
        await setWebHours(16);
        const browser = await login(BROWSER);
        await age(browser.session, 17);

        const res = await flight.fetch('/api/login/refresh', {
            method: 'POST',
            body: { refresh: browser.refresh },
        }, false);
        assert.deepEqual(res.body, {
            status: 401,
            message: 'Session has expired',
            messages: [],
        });
        assert.equal(await exists(browser.session), false);
    } catch (err) {
        assert.ifError(err);
    }
});

test('GET: api/login - a browser token stops working at the limit although it has not expired', async () => {
    try {
        await setWebHours(16);
        const browser = await login(BROWSER);

        const before = await flight.fetch('/api/login', {
            method: 'GET',
            auth: { bearer: browser.token },
        }, false);
        assert.equal(before.status, 200);

        await age(browser.session, 17);

        const after = await flight.fetch('/api/login', {
            method: 'GET',
            auth: { bearer: browser.token },
        }, false);
        assert.deepEqual(after.body, {
            status: 401,
            message: 'Session has expired',
            messages: [],
        });
        assert.equal(await exists(browser.session), false);
    } catch (err) {
        assert.ifError(err);
    }
});

test('GET: api/login - setting the limit ends the browser sessions that are already older', async () => {
    try {
        await setWebHours(0);
        const browser = await login(BROWSER);
        const app = await login(ANDROID_APP);
        await age(browser.session, 40);
        await age(app.session, 40);

        const open = await flight.fetch('/api/login', {
            method: 'GET',
            auth: { bearer: browser.token },
        }, false);
        assert.equal(open.status, 200);

        await setWebHours(16);

        const ended = await flight.fetch('/api/login', {
            method: 'GET',
            auth: { bearer: browser.token },
        }, false);
        assert.equal(ended.status, 401);

        const kept = await flight.fetch('/api/login', {
            method: 'GET',
            auth: { bearer: app.token },
        }, false);
        assert.equal(kept.status, 200);
    } catch (err) {
        assert.ifError(err);
    }
});

test('GET: api/login - an app or script session is not limited however old it is', async () => {
    try {
        await setWebHours(16);
        const app = await login(ANDROID_APP);
        const script = await login(SCRIPT);
        await age(app.session, 400);
        await age(script.session, 400);

        for (const session of [app, script]) {
            const res = await flight.fetch('/api/login', {
                method: 'GET',
                auth: { bearer: session.token },
            }, false);
            assert.equal(res.status, 200);
        }

        const refreshed = await flight.fetch('/api/login/refresh', {
            method: 'POST',
            body: { refresh: app.refresh },
        }, true);
        assert.equal(lifetime(refreshed.body.token), 192 * 3600);
    } catch (err) {
        assert.ifError(err);
    }
});

test('PUT: api/config - setting login::web::expiry back to 0 removes the limit', async () => {
    try {
        await setWebHours(16);
        const browser = await login(BROWSER);
        await age(browser.session, 17);
        await setWebHours(0);

        const res = await flight.fetch('/api/login', {
            method: 'GET',
            auth: { bearer: browser.token },
        }, false);
        assert.equal(res.status, 200);

        const next = await login(BROWSER);
        assert.equal(lifetime(next.token), 192 * 3600);
    } catch (err) {
        assert.ifError(err);
    }
});

flight.landing();
