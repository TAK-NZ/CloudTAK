import test, { mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import Err from '@openaddresses/batch-error';
import Provider from '../stateless/lib/provider.js';
import AuthentikProvider from '../stateless/lib/authentik-provider.js';
import { renewCertificateAutomatically, resetCertAutoRenew } from '../stateless/lib/cert-auto-renew.js';

const OLD = { cert: 'old-cert', key: 'old-key', ca: [] as string[] };
const NEW = { cert: 'new-cert', key: 'new-key', ca: ['ca'] };

function fixture() {
    const commits: Array<{ username: string, patch: Record<string, unknown> }> = [];
    const profile = { username: 'user@example.com', auth: OLD } as never;
    const config = {
        server: { webtak: 'https://tak.example.com:8443' },
        models: {
            Profile: {
                from: async () => profile,
                commit: async (username: string, patch: Record<string, unknown>) => {
                    commits.push({ username, patch });
                    return { ...(profile as object), ...patch };
                },
            },
        },
    } as never;
    return { config, profile, commits };
}

let enrolled = 0;
let synced: string[] = [];

beforeEach(() => {
    process.env.AUTHENTIK_URL = 'https://authentik.example.com';
    process.env.AUTHENTIK_API_TOKEN_SECRET_ARN = 'arn:aws:secretsmanager:us-east-1:123456789012:secret:token';
    resetCertAutoRenew();
    enrolled = 0;
    synced = [];
    mock.method(AuthentikProvider, 'init', async () => ({
        enrollUserCertificate: async () => {
            enrolled++;
            await new Promise((resolve) => setTimeout(resolve, 10));
            return NEW;
        },
    }));
    mock.method(Provider.prototype, 'valid', async (profile: unknown) => profile);
    mock.method(Provider.prototype, 'profileSync', async (username: string) => {
        synced.push(username);
    });
});

afterEach(() => {
    mock.restoreAll();
    delete process.env.AUTHENTIK_URL;
    delete process.env.AUTHENTIK_API_TOKEN_SECRET_ARN;
});

test('renewCertificateAutomatically - does nothing without an Authentik provider', async () => {
    delete process.env.AUTHENTIK_URL;
    const { config, profile, commits } = fixture();

    assert.equal(await renewCertificateAutomatically(config, profile), undefined);
    assert.equal(enrolled, 0);
    assert.equal(commits.length, 0);
});

test('renewCertificateAutomatically - enrols a new certificate and drops the open connections', async () => {
    const { config, profile, commits } = fixture();

    const updated = await renewCertificateAutomatically(config, profile);

    assert.deepEqual(updated?.auth, NEW);
    assert.deepEqual(commits, [{ username: 'user@example.com', patch: { auth: NEW } }]);
    assert.deepEqual(synced, ['user@example.com']);
});

test('renewCertificateAutomatically - callers at the same moment share one enrolment', async () => {
    const { config, profile } = fixture();

    const all = await Promise.all([1, 2, 3].map(() => renewCertificateAutomatically(config, profile)));

    assert.equal(enrolled, 1);
    assert.ok(all.every((p) => p?.auth === NEW));
});

test('renewCertificateAutomatically - a failed enrolment is not repeated on every check', async () => {
    mock.restoreAll();
    mock.method(AuthentikProvider, 'init', async () => ({
        enrollUserCertificate: async () => {
            enrolled++;
            throw new Err(404, null, 'User not found in Authentik');
        },
    }));
    mock.method(console, 'error', () => {});
    const { config, profile, commits } = fixture();

    assert.equal(await renewCertificateAutomatically(config, profile), undefined);
    assert.equal(await renewCertificateAutomatically(config, profile), undefined);

    assert.equal(enrolled, 1);
    assert.equal(commits.length, 0);
});

test('renewCertificateAutomatically - a certificate TAK Server rejects does not count as renewed', async () => {
    mock.restoreAll();
    mock.method(AuthentikProvider, 'init', async () => ({ enrollUserCertificate: async () => NEW }));
    mock.method(Provider.prototype, 'profileSync', async () => {});
    mock.method(Provider.prototype, 'valid', async () => {
        throw new Err(401, null, 'Certificate is Revoked');
    });
    mock.method(console, 'error', () => {});
    const { config, profile } = fixture();

    assert.equal(await renewCertificateAutomatically(config, profile), undefined);
});

test('renewCertificateAutomatically - an unreachable TAK Server does not undo an enrolment', async () => {
    mock.restoreAll();
    mock.method(AuthentikProvider, 'init', async () => ({ enrollUserCertificate: async () => NEW }));
    mock.method(Provider.prototype, 'profileSync', async () => {});
    mock.method(Provider.prototype, 'valid', async () => {
        throw new Err(502, null, 'TAK Server unreachable');
    });
    mock.method(console, 'error', () => {});
    const { config, profile } = fixture();

    assert.deepEqual((await renewCertificateAutomatically(config, profile))?.auth, NEW);
});
