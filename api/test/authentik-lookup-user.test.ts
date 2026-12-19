import test from 'node:test';
import assert from 'node:assert';
import Sinon from 'sinon';
import AuthentikProvider from '../stateless/lib/authentik-provider.js';
import { rolesFromGroups } from '../stateless/lib/oidc.js';
import type Config from '../common/config.js';

function provider(): AuthentikProvider {
    const authentik = new AuthentikProvider({} as Config, 'https://account.example.com', 'arn:fake');
    Sinon.stub(authentik, 'auth').resolves({ expires: new Date(Date.now() + 60_000), token: 'fake-token' });
    return authentik;
}

function page(results: unknown[]): Response {
    return new Response(JSON.stringify({ results, pagination: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

const USER = {
    pk: 5,
    username: 'Jane.Doe',
    is_active: true,
    groups: ['uuid-1'],
    groups_obj: [{ pk: 'uuid-1', name: 'CloudTAKSystemAdmin' }, { pk: 'uuid-2', name: 'tak_Response - Waikato' }],
};

test('lookupUser - a user found by name is returned with the group names', async () => {
    const fetchStub = Sinon.stub(globalThis, 'fetch').resolves(page([USER]));
    try {
        const found = await provider().lookupUser('jane.doe');
        assert.deepEqual(found, { active: true, groups: ['CloudTAKSystemAdmin', 'tak_Response - Waikato'] });
        assert.equal(fetchStub.callCount, 1);
        const url = new URL(fetchStub.firstCall.args[0] as URL);
        assert.equal(url.pathname, '/api/v3/core/users/');
        assert.equal(url.searchParams.get('username'), 'jane.doe');
        assert.equal(url.searchParams.get('include_groups'), 'true');
        const headers = fetchStub.firstCall.args[1]?.headers as Record<string, string>;
        assert.equal(headers.Authorization, 'Bearer fake-token');
    } finally {
        Sinon.restore();
    }
});

test('lookupUser - a name that differs only in case is found by a search', async () => {
    const fetchStub = Sinon.stub(globalThis, 'fetch');
    fetchStub.onFirstCall().resolves(page([]));
    fetchStub.onSecondCall().resolves(page([{ ...USER, username: 'someone.else' }, USER]));
    try {
        const found = await provider().lookupUser('jane.doe');
        assert.equal(found?.active, true);
        assert.equal(new URL(fetchStub.secondCall.args[0] as URL).searchParams.get('search'), 'jane.doe');
    } finally {
        Sinon.restore();
    }
});

test('lookupUser - a user Authentik does not have is null', async () => {
    Sinon.stub(globalThis, 'fetch').callsFake(async () => page([{ ...USER, username: 'someone.else' }]));
    try {
        assert.equal(await provider().lookupUser('jane.doe'), null);
    } finally {
        Sinon.restore();
    }
});

test('lookupUser - an inactive user is reported inactive', async () => {
    Sinon.stub(globalThis, 'fetch').resolves(page([{ ...USER, is_active: false }]));
    try {
        assert.equal((await provider().lookupUser('jane.doe'))?.active, false);
    } finally {
        Sinon.restore();
    }
});

test('lookupUser - an answer without groups_obj has no groups', async () => {
    Sinon.stub(globalThis, 'fetch').resolves(page([{ pk: 5, username: 'jane.doe', is_active: true }]));
    try {
        assert.deepEqual(await provider().lookupUser('jane.doe'), { active: true, groups: [] });
    } finally {
        Sinon.restore();
    }
});

test('lookupUser - a refusal by Authentik throws, it does not mean the user is gone', async () => {
    Sinon.stub(globalThis, 'fetch').resolves(new Response('forbidden', { status: 403 }));
    try {
        await assert.rejects(provider().lookupUser('jane.doe'), (err: { status?: number }) => err.status === 502);
    } finally {
        Sinon.restore();
    }
});

test('rolesFromGroups - the System Administrator group and agency groups', () => {
    assert.deepEqual(rolesFromGroups([]), { system_admin: false, agency_admin: [] });
    assert.deepEqual(rolesFromGroups(['CloudTAKSystemAdmin']), { system_admin: true, agency_admin: [] });
    assert.deepEqual(rolesFromGroups(['CloudTAKAgency12', 'CloudTAKAgency12', 'CloudTAKAgency3']), { system_admin: false, agency_admin: [12, 3] });
});

test('rolesFromGroups - ignores agency groups without a positive number', () => {
    assert.deepEqual(rolesFromGroups(['CloudTAKAgency', 'CloudTAKAgencyX', 'CloudTAKAgency0', 'CloudTAKAgency-4']).agency_admin, []);
});

test('rolesFromGroups - the group names can be set in the environment', () => {
    process.env.OIDC_SYSTEM_ADMIN_GROUP = 'Admins';
    process.env.OIDC_AGENCY_ADMIN_GROUP_PREFIX = 'Agency-';
    try {
        assert.deepEqual(rolesFromGroups(['Admins', 'Agency-9', 'CloudTAKSystemAdmin']), { system_admin: true, agency_admin: [9] });
    } finally {
        delete process.env.OIDC_SYSTEM_ADMIN_GROUP;
        delete process.env.OIDC_AGENCY_ADMIN_GROUP_PREFIX;
    }
});
