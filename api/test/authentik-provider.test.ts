import test from 'node:test';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    asTakGroup,
    asTakRole,
    agencyScope,
    agencyInScope,
    SCOPE_ALL,
    machineUsernameFor,
    machineUsernameFromCertSubject,
    machineUsernameForConnection,
    caChain,
    isMachineUser,
    channelGroupName,
    isDuplicateUsernameError,
    withAppPasswordToken,
    humanCertClientUid,
    signHumanClientCertificate,
} from '../stateless/lib/authentik-provider.js';

/**
 * Regression coverage for an outage where an Authentik `takColor` attribute
 * set to the literal string "None" (consistent with an external script
 * doing something like `str(some_attr)` on an unset attribute) was written
 * straight through to a user's ProfileConfig. `tak_group` is stored as free
 * text but `GET /api/profile`'s response schema validates it against the
 * TAKGroup enum, so the bad value made every subsequent profile fetch for
 * that user fail with a 400 - the map could never boot, since it depends on
 * a successful profile fetch during login. Nothing on the write path
 * validated the attribute before this fix.
 */

test('asTakGroup: accepts every real TAK team colour', () => {
    for (const group of [
        'White', 'Yellow', 'Orange', 'Magenta', 'Red', 'Maroon', 'Purple',
        'Dark Blue', 'Blue', 'Cyan', 'Teal', 'Green', 'Dark Green', 'Brown',
    ]) {
        assert.equal(asTakGroup(group, 'user@example.com'), group);
    }
});

test('asTakGroup: rejects the literal string "None" - the actual outage value', () => {
    assert.equal(asTakGroup('None', 'user@example.com'), undefined);
});

test('asTakGroup: rejects an arbitrary invalid string', () => {
    assert.equal(asTakGroup('Not A Colour', 'user@example.com'), undefined);
});

test('asTakGroup: rejects empty string, undefined, null and non-string values', () => {
    assert.equal(asTakGroup('', 'user@example.com'), undefined);
    assert.equal(asTakGroup(undefined, 'user@example.com'), undefined);
    assert.equal(asTakGroup(null, 'user@example.com'), undefined);
    assert.equal(asTakGroup(42, 'user@example.com'), undefined);
    assert.equal(asTakGroup(['Blue'], 'user@example.com'), undefined);
});

test('asTakGroup: is case-sensitive - Authentik attributes must match the enum exactly', () => {
    assert.equal(asTakGroup('blue', 'user@example.com'), undefined);
    assert.equal(asTakGroup('BLUE', 'user@example.com'), undefined);
});

test('asTakRole: accepts every real TAK role', () => {
    for (const role of [
        'Team Member', 'Team Lead', 'HQ', 'Sniper', 'Medic',
        'Forward Observer', 'RTO', 'K9',
    ]) {
        assert.equal(asTakRole(role, 'user@example.com'), role);
    }
});

test('asTakRole: rejects the literal string "None"', () => {
    assert.equal(asTakRole('None', 'user@example.com'), undefined);
});

test('asTakRole: rejects an arbitrary invalid string', () => {
    assert.equal(asTakRole('Not A Role', 'user@example.com'), undefined);
});

test('asTakRole: rejects empty string, undefined, null and non-string values', () => {
    assert.equal(asTakRole('', 'user@example.com'), undefined);
    assert.equal(asTakRole(undefined, 'user@example.com'), undefined);
    assert.equal(asTakRole(null, 'user@example.com'), undefined);
    assert.equal(asTakRole(7, 'user@example.com'), undefined);
});

/**
 * Agency scoping — the guard behind the privilege-escalation fix.
 *
 * The ETL agency/channel listings and machine-user creation used to ignore the
 * caller's CloudTAK role and return/allow everything. agencyInScope() is the
 * predicate the provider now applies to every agency group (agencies()) and to
 * a channel group's owning-agency FK (channels()). If this predicate is wrong,
 * a non-system-admin agency admin either sees agencies/channels they shouldn't
 * (the original bug) or is locked out of their own.
 */

test('agencyInScope: system-admin scope sees every agency', () => {
    assert.equal(agencyInScope(SCOPE_ALL, 1), true);
    assert.equal(agencyInScope(SCOPE_ALL, 999), true);
    // Even a missing/garbage id is "visible" to a system admin.
    assert.equal(agencyInScope(SCOPE_ALL, undefined), true);
});

test('agencyInScope: scoped caller sees only their agencies', () => {
    const scope = agencyScope([1, 3]);
    assert.equal(agencyInScope(scope, 1), true);
    assert.equal(agencyInScope(scope, 3), true);
    assert.equal(agencyInScope(scope, 2), false);
    assert.equal(agencyInScope(scope, 4), false);
});

test('agencyInScope: an empty scope (no agency_admin) sees nothing', () => {
    const scope = agencyScope([]);
    assert.equal(agencyInScope(scope, 1), false);
    assert.equal(agencyInScope(scope, 0), false);
});

test('agencyInScope: coerces numeric-string ids (Authentik attributes are free text)', () => {
    const scope = agencyScope([1]);
    assert.equal(agencyInScope(scope, '1'), true);
    assert.equal(agencyInScope(scope, '2'), false);
});

test('agencyInScope: rejects a missing or non-numeric agencyId for a scoped caller', () => {
    const scope = agencyScope([1]);
    assert.equal(agencyInScope(scope, undefined), false);
    assert.equal(agencyInScope(scope, null), false);
    assert.equal(agencyInScope(scope, 'not-a-number'), false);
    // NaN must never match a scoped caller (would otherwise leak unowned groups).
    assert.equal(agencyInScope(scope, NaN), false);
});

/**
 * De-duplication of agency ids.
 *
 * A real profile was observed with agency_admin = [1, 1] — the login group
 * parser pushed an id per matching CloudTAKAgency* group without de-duping,
 * and a caller could arrive with the same agency listed twice. agencyScope()
 * must collapse duplicates so downstream membership checks and any
 * count-based UI logic (e.g. auto-select-when-single-agency) behave correctly.
 */

test('agencyScope: collapses duplicate agency ids into a single membership', () => {
    const scope = agencyScope([1, 1]);
    assert.equal(agencyInScope(scope, 1), true);
    assert.equal(agencyInScope(scope, 2), false);
    // The internal set must hold one entry, not two.
    assert.equal(scope.all, false);
    if (!scope.all) assert.equal(scope.agencyIds.size, 1);
});

/**
 * Machine-user identity + naming.
 *
 * The connection-delete flow must find and delete exactly the right Authentik
 * service account. It derives the username from the connection's certificate
 * CN (authoritative, survives a rename), falling back to re-deriving from the
 * connection name. isMachineUser() is the guard that stops us ever deleting a
 * human account - it cannot use a `machineUser` attribute because the
 * service_account create endpoint drops custom attributes.
 */

test('machineUsernameFor: agency-owned uses etl-agency{id}- prefix and sanitises', () => {
    assert.equal(machineUsernameFor('Amazon Web Services', 1), 'etl-agency1-amazon-web-services');
});

test('machineUsernameFor: no agency omits the agency segment', () => {
    assert.equal(machineUsernameFor('Amazon Web Services'), 'etl-amazon-web-services');
    assert.equal(machineUsernameFor('Amazon Web Services', null), 'etl-amazon-web-services');
});

test('machineUsernameFor: collapses non-alphanumerics to hyphens, lowercases', () => {
    assert.equal(machineUsernameFor('Foo/Bar 99!', 3), 'etl-agency3-foo-bar-99-');
});

test('machineUsernameFromCertSubject: extracts CN from comma-separated subject', () => {
    assert.equal(
        machineUsernameFromCertSubject('CN=etl-agency1-amazon-web-services, O=TAK, OU=CloudTAK'),
        'etl-agency1-amazon-web-services',
    );
});

test('machineUsernameFromCertSubject: handles CN not first and newline-separated', () => {
    assert.equal(
        machineUsernameFromCertSubject('O=TAK\nCN=etl-foo\nOU=CloudTAK'),
        'etl-foo',
    );
});

test('machineUsernameFromCertSubject: returns undefined when no CN or empty input', () => {
    assert.equal(machineUsernameFromCertSubject('O=TAK, OU=CloudTAK'), undefined);
    assert.equal(machineUsernameFromCertSubject(''), undefined);
    assert.equal(machineUsernameFromCertSubject(undefined), undefined);
    assert.equal(machineUsernameFromCertSubject(null), undefined);
});

test('isMachineUser: true only for service accounts with the etl- username prefix', () => {
    assert.equal(isMachineUser({ type: 'service_account', username: 'etl-agency1-aws' }), true);
    // A human (internal) account, even if named like one, is never a machine user.
    assert.equal(isMachineUser({ type: 'internal', username: 'etl-agency1-aws' }), false);
    // A service account that is not an ETL machine user must not be deleted.
    assert.equal(isMachineUser({ type: 'service_account', username: 'ak-outpost-abc' }), false);
    assert.equal(isMachineUser({ type: 'service_account' }), false);
    assert.equal(isMachineUser({ username: 'etl-agency1-aws' }), false);
});

/**
 * Channel access -> Authentik group name mapping.
 *   duplex -> base tak_<Channel>
 *   read   -> tak_<Channel>_READ
 *   write  -> tak_<Channel>_WRITE
 */

test('channelGroupName: duplex resolves to the base group', () => {
    assert.equal(channelGroupName('tak_', 'Teams - AWS', 'duplex'), 'tak_Teams - AWS');
    // Anything unrecognised also falls back to the base (duplex) group.
    assert.equal(channelGroupName('tak_', 'Teams - AWS', 'whatever'), 'tak_Teams - AWS');
});

test('channelGroupName: read/write resolve to the suffixed variants (case-insensitive)', () => {
    assert.equal(channelGroupName('tak_', 'Teams - AWS', 'read'), 'tak_Teams - AWS_READ');
    assert.equal(channelGroupName('tak_', 'Teams - AWS', 'write'), 'tak_Teams - AWS_WRITE');
    assert.equal(channelGroupName('tak_', 'Teams - AWS', 'READ'), 'tak_Teams - AWS_READ');
    assert.equal(channelGroupName('tak_', 'Teams - AWS', 'Write'), 'tak_Teams - AWS_WRITE');
});

/**
 * Duplicate-username detection on service-account creation.
 *
 * The machine-user username is derived deterministically from the connection
 * name + agency, so creating a second one collides on Authentik's unique
 * constraint. We classify that specific 400 so the route can return an
 * actionable 409 instead of an opaque 500 "Authentik Service Account Creation
 * Error". Verified live: a duplicate returns 400 {"name":["This field must be
 * unique."]}.
 */

test('isDuplicateUsernameError: true for the Authentik unique-constraint 400', () => {
    assert.equal(isDuplicateUsernameError(400, '{"name":["This field must be unique."]}'), true);
    // Case-insensitive on the message.
    assert.equal(isDuplicateUsernameError(400, '{"name":["This Field Must Be Unique."]}'), true);
});

test('isDuplicateUsernameError: false for other 400s and non-400 statuses', () => {
    // A different 400 (e.g. validation) is not a duplicate.
    assert.equal(isDuplicateUsernameError(400, '{"username":["This field is required."]}'), false);
    // Same message text but a non-400 status is not treated as a duplicate.
    assert.equal(isDuplicateUsernameError(500, 'must be unique'), false);
    assert.equal(isDuplicateUsernameError(403, 'forbidden'), false);
    assert.equal(isDuplicateUsernameError(400, ''), false);
});

function selfSignedCert(cn: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'machine-user-'));
    try {
        execFileSync('openssl', [
            'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
            '-subj', `/CN=${cn}`, '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'),
        ], { stdio: 'ignore' });
        return readFileSync(join(dir, 'c.pem'), 'utf8');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
/**
 * connection.username is the login of whoever created the connection, so the
 * renew routes must resolve the machine user from the stored cert instead.
 */
test('machineUsernameForConnection: uses the certificate CN, not the creator login', () => {
    assert.equal(machineUsernameForConnection({
        name: 'Renamed Later',
        agency: 1,
        auth: { cert: selfSignedCert('etl-agency1-original-name') },
    }), 'etl-agency1-original-name');
});
test('machineUsernameForConnection: falls back to the name convention when the cert is unparseable', () => {
    assert.equal(machineUsernameForConnection({
        name: 'My Layer',
        agency: 2,
        auth: { cert: 'not a certificate' },
    }), 'etl-agency2-my-layer');
});
test('machineUsernameForConnection: refuses a certificate that belongs to a human account', () => {
    assert.equal(machineUsernameForConnection({
        name: 'My Layer',
        auth: { cert: selfSignedCert('person@example.com') },
    }), undefined);
});

test('caChain: collects every ca<N> field in numeric order, not just ca0 and ca1', () => {
    assert.deepEqual(caChain({
        signedCert: 'CERT',
        ca10: 'TEN',
        ca2: 'TWO',
        ca0: 'ZERO',
        ca1: 'ONE',
    }), ['ZERO', 'ONE', 'TWO', 'TEN']);
});
test('caChain: ignores other fields and empty values', () => {
    assert.deepEqual(caChain({ signedCert: 'CERT', ca0: 'ZERO', ca1: '', cadence: 'x', ca: 'y', ca2: 3 }), ['ZERO']);
    assert.deepEqual(caChain({ signedCert: 'CERT' }), []);
});

/**
 * Certificate enrolment logs in to TAK Server (and so to the LDAP bind) as the user. People can bind with app
 * passwords only, so the enrolment mints a short-lived app password instead of setting an account password.
 */
function fakeAuthentik(opts: { createStatus?: number; viewBody?: unknown } = {}) {
    const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
    const fetchFn = (async (input: URL | string, init: RequestInit = {}) => {
        const url = new URL(String(input));
        const method = init.method || 'GET';
        calls.push({ method, path: url.pathname, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
        if (method === 'POST') return new Response('{}', { status: opts.createStatus ?? 201 });
        if (method === 'DELETE') return new Response(null, { status: 204 });
        return new Response(JSON.stringify(opts.viewBody ?? { key: 'the-app-password' }), { status: 200 });
    }) as typeof fetch;
    return { calls, fetchFn };
}

test('withAppPasswordToken: creates an app password for the user, hands it to the callback, then deletes it', async () => {
    const { calls, fetchFn } = fakeAuthentik();
    const seen: string[] = [];
    const result = await withAppPasswordToken('https://account.example.test', 'admin-token', { pk: 42, username: 'chris@example.test' },
        async (key) => { seen.push(key); return 'done'; },
        { fetchFn, now: () => Date.parse('2026-12-01T00:00:00Z') });
    assert.equal(result, 'done');
    assert.deepEqual(seen, ['the-app-password']);
    assert.deepEqual(calls.map(c => `${c.method} ${c.path.replace(/cloudtak-enroll-[0-9a-f]+/, 'ID')}`), [
        'POST /api/v3/core/tokens/',
        'GET /api/v3/core/tokens/ID/view_key/',
        'DELETE /api/v3/core/tokens/ID/',
    ]);
    const body = calls[0].body!;
    assert.equal(body.intent, 'app_password');
    assert.equal(body.user, 42);
    assert.equal(body.expiring, true);
    assert.equal(body.expires, '2026-12-01T00:10:00.000Z');
    assert.match(String(body.identifier), /^cloudtak-enroll-[0-9a-f]{24}$/);
});

test('withAppPasswordToken: deletes the app password when the callback fails, and passes the error on', async () => {
    const { calls, fetchFn } = fakeAuthentik();
    await assert.rejects(
        withAppPasswordToken('https://account.example.test', 't', { pk: 1, username: 'u' }, async () => { throw new Error('TAK Server said no'); }, { fetchFn }),
        /TAK Server said no/,
    );
    assert.equal(calls.at(-1)!.method, 'DELETE');
});

test('withAppPasswordToken: when it cannot create the app password it stops before the callback and deletes nothing', async () => {
    const { calls, fetchFn } = fakeAuthentik({ createStatus: 403 });
    let ran = false;
    await assert.rejects(
        withAppPasswordToken('https://account.example.test', 't', { pk: 1, username: 'u' }, async () => { ran = true; return 1; }, { fetchFn }),
    );
    assert.equal(ran, false);
    assert.deepEqual(calls.map(c => c.method), ['POST']);
});

test('withAppPasswordToken: an answer without a key is an error, and the app password is still deleted', async () => {
    const { calls, fetchFn } = fakeAuthentik({ viewBody: {} });
    await assert.rejects(withAppPasswordToken('https://account.example.test', 't', { pk: 1, username: 'u' }, async () => 1, { fetchFn }));
    assert.equal(calls.at(-1)!.method, 'DELETE');
});

/**
 * A person can be enrolled two ways (the token exchange and the app-password fallback). Both must sign with the
 * SAME TAK Server client uid, because TAK Server only treats a newer certificate as a replacement of an older one
 * when the client uid matches. The fallback used to go through node-tak's Credentials.generate(), which signs as
 * `<username> (ETL)`, so a person enrolled by both paths held two active certificates: `(ETL)` from the fallback
 * and `(Web)` from the exchange.
 */
const CONFIG_XML = '<ns2:certificateConfig><nameEntries><nameEntry name="O" value="TAK"/><nameEntry name="OU" value="TAK Unit"/></nameEntries></ns2:certificateConfig>';
function fakeTakServer(opts: { status?: number; body?: string } = {}) {
    const requests: { url: URL; method?: string; headers: Record<string, string>; body?: string }[] = [];
    const fetchFn = (async (input: URL | string, init: RequestInit = {}) => {
        requests.push({ url: new URL(String(input)), method: init.method, headers: init.headers as Record<string, string>, body: init.body as string });
        return new Response(opts.body ?? JSON.stringify({ signedCert: 'SIGNED', ca0: 'CA0', ca1: 'CA1' }), { status: opts.status ?? 200 });
    }) as typeof fetch;
    const csrCalls: { organization?: string; organizationUnit?: string; commonName: string }[] = [];
    const createCsr = async (options: { organization?: string; organizationUnit?: string; commonName: string }) => {
        csrCalls.push(options);
        return { csr: 'THE-CSR', clientKey: 'THE-KEY' };
    };
    return { requests, fetchFn, createCsr, csrCalls };
}
test('humanCertClientUid: a person is always signed as "<username> (Web)"', () => {
    assert.equal(humanCertClientUid('chris@example.test'), 'chris@example.test (Web)');
});
test('signHumanClientCertificate: signs the CSR as the Web client uid with the caller\'s Authorization header', async () => {
    const { requests, fetchFn, createCsr, csrCalls } = fakeTakServer();
    const result = await signHumanClientCertificate({
        takServerUrl: 'https://tak.example.test:8446', username: 'chris@example.test', configXml: CONFIG_XML,
        authorization: 'Bearer abc', label: '[M2M]',
    }, { fetchFn, createCsr });
    assert.deepEqual(csrCalls, [{ organization: 'TAK', organizationUnit: 'TAK Unit', commonName: 'chris@example.test' }]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url.pathname, '/Marti/api/tls/signClient/v2');
    assert.equal(requests[0].url.searchParams.get('clientUid'), 'chris@example.test (Web)');
    assert.equal(requests[0].url.searchParams.get('version'), '3');
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].headers.Authorization, 'Bearer abc');
    assert.equal(requests[0].body, 'THE-CSR');
    assert.deepEqual(result, {
        cert: '-----BEGIN CERTIFICATE-----\nSIGNED\n-----END CERTIFICATE-----',
        key: 'THE-KEY',
        ca: ['CA0', 'CA1'],
    });
});
test('signHumanClientCertificate: the token exchange and the app-password fallback sign with the same client uid', async () => {
    const uids: (string | null)[] = [];
    for (const authorization of ['Bearer exchanged-token', 'Basic ' + btoa('chris@example.test:app-password')]) {
        const { requests, fetchFn, createCsr } = fakeTakServer();
        await signHumanClientCertificate({
            takServerUrl: 'https://tak.example.test:8446', username: 'chris@example.test', configXml: CONFIG_XML, authorization, label: 'x',
        }, { fetchFn, createCsr });
        assert.equal(requests[0].headers.Authorization, authorization);
        uids.push(requests[0].url.searchParams.get('clientUid'));
    }
    assert.deepEqual(uids, ['chris@example.test (Web)', 'chris@example.test (Web)']);
});
test('signHumanClientCertificate: never signs a person as (ETL)', async () => {
    const { requests, fetchFn, createCsr } = fakeTakServer();
    await signHumanClientCertificate({
        takServerUrl: 'https://tak.example.test:8446', username: 'someone', configXml: CONFIG_XML, authorization: 'Basic x', label: 'x',
    }, { fetchFn, createCsr });
    assert.doesNotMatch(String(requests[0].url.searchParams.get('clientUid')), /\(ETL\)/);
});
test('signHumanClientCertificate: a refusal from TAK Server is an error that names the path and carries the status', async () => {
    const { fetchFn, createCsr } = fakeTakServer({ status: 401, body: 'nope' });
    await assert.rejects(
        signHumanClientCertificate({ takServerUrl: 'https://tak.example.test', username: 'u', configXml: CONFIG_XML, authorization: 'Basic x', label: '[app-password]' }, { fetchFn, createCsr }),
        /\[app-password\] TAK Server signClient\/v2 rejected the credentials \(401\): nope/,
    );
});
test('signHumanClientCertificate: an answer that is not JSON is an error', async () => {
    const { fetchFn, createCsr } = fakeTakServer({ body: '<html>login</html>' });
    await assert.rejects(
        signHumanClientCertificate({ takServerUrl: 'https://tak.example.test', username: 'u', configXml: CONFIG_XML, authorization: 'Basic x', label: '[M2M]' }, { fetchFn, createCsr }),
        /\[M2M\] TAK Server signClient\/v2 response was not valid JSON/,
    );
});
test('signHumanClientCertificate: a config answer that is not XML is an error and no certificate is requested', async () => {
    const { requests, fetchFn, createCsr } = fakeTakServer();
    await assert.rejects(
        signHumanClientCertificate({ takServerUrl: 'https://tak.example.test', username: 'u', configXml: '<a><b></a>', authorization: 'Basic x', label: '[M2M]' }, { fetchFn, createCsr }),
        /Unexpected close tag/,
    );
    assert.equal(requests.length, 0);
});
test('enrolment guard: only the machine-user renewal still calls node-tak Credentials.generate()', () => {
    // Credentials.generate() signs as "<username> (ETL)". Service accounts keep that on purpose; a person must go
    // through signHumanClientCertificate. The source is read as text, so a person-enrolment path that goes back to
    // generate() fails here with the offending text named.
    const source = readFileSync(new URL('../stateless/lib/authentik-provider.ts', import.meta.url), 'utf8');
    const renewalAt = source.indexOf('async renewConnectionCertificate(');
    assert.ok(renewalAt > 0, 'renewConnectionCertificate not found: this guard needs updating');
    // Comments are stripped first: they legitimately explain why generate() is not used.
    const personPaths = source.slice(0, renewalAt).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.equal(
        personPaths.includes('Credentials.generate('),
        false,
        'A person-enrolment path calls Credentials.generate(), which signs as "<username> (ETL)". Use signHumanClientCertificate so every person has one client uid.',
    );
    assert.ok(source.slice(renewalAt).includes('Credentials.generate('), 'the machine-user renewal no longer uses Credentials.generate(): this guard needs updating');
});
