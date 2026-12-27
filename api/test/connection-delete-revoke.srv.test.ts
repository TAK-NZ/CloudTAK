import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { X509Certificate } from 'node:crypto';
import Sinon from 'sinon';
import Flight from './flight.js';
import S3 from '../common/aws/s3.js';

const flight = new Flight();

flight.init({ takserver: true });
flight.takeoff();
flight.user();
flight.server('admin@example.com', 'password123');

/** The certificate hashes TAK Server was asked to revoke */
const revoked: string[] = [];

test.before(() => {
    Sinon.stub(S3, 'del').resolves();
});

test.after(() => {
    Sinon.restore();
});

/** Like TAK Server: a certificate is found by its fingerprint with colons only, anything else is a 500 */
function mockRevoke() {
    flight.tak.mockMarti.unshift(async (request, response) => {
        const match = /^\/Marti\/api\/certadmin\/cert\/([^/?]+)$/.exec(request.url ?? '');
        if (request.method !== 'DELETE' || !match) return false;

        if (!/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(match[1])) {
            response.statusCode = 500;
            response.end('<html><head><title>TAK Server resource unavailable or not allowed.</title></head></html>');
            return true;
        }

        revoked.push(match[1]);
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ version: '3', type: 'TakCert', data: {} }));
        return true;
    });
}

/** Connections are disabled so nothing connects to the mock TAK Server */
async function createAndDelete(name: string, subject: string, user: string): Promise<string> {
    flight.clientCert(user, subject);
    const cert = String(fs.readFileSync(`/tmp/cloudtak-test-${user}.cert`));

    const created = await flight.fetch('/api/connection', {
        method: 'POST',
        auth: { bearer: flight.token.admin },
        body: {
            name,
            description: 'revoke on delete',
            enabled: false,
            auth: {
                key: String(fs.readFileSync(`/tmp/cloudtak-test-${user}.key`)),
                cert,
                ca: [],
            },
        },
    }, true);

    const res = await flight.fetch(`/api/connection/${created.body.id}`, {
        method: 'DELETE',
        auth: { bearer: flight.token.admin },
    }, true);
    assert.equal(res.body.message, 'Connection Deleted');

    return new X509Certificate(cert).fingerprint256;
}

test('DELETE: api/connection/:id - revokes the certificate of a machine user', async () => {
    mockRevoke();
    revoked.length = 0;

    const fingerprint = await createAndDelete('Revoke Machine', '/CN=etl-agency1-revoke', 'etl-agency1-revoke');

    assert.deepEqual(revoked, [fingerprint]);
});

test('DELETE: api/connection/:id - leaves a certificate that is not a machine user\'s', async () => {
    revoked.length = 0;

    await createAndDelete('Revoke Human', '/CN=Alice', 'alice');
    await createAndDelete('Revoke Admin', '/CN=admin', 'revoke-admin');

    assert.deepEqual(revoked, []);
});

flight.landing();
