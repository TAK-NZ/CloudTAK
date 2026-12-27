import test from 'node:test';
import assert from 'node:assert';
import CP from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import type { AddressInfo } from 'node:net';
import { X509Certificate } from 'node:crypto';
import { generateClientP12, generateTrustP12, withRootCA } from '../stateless/lib/certificate.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudtak-test-download-'));
const file = (name: string) => path.join(dir, name);
const read = (name: string) => String(fs.readFileSync(file(name)));
const run = (command: string) => CP.execSync(command, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }).toString();

/** A CA, or with an issuer and no `ca` an end certificate */
function issue(name: string, issuer?: string, ca = true): void {
    fs.writeFileSync(file(`${name}.ext`), `basicConstraints=critical,CA:${ca ? 'TRUE' : 'FALSE'}\n`);
    if (!issuer) {
        run(`openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=${name}" -keyout ${name}.key -out ${name}.pem`);
        return;
    }
    run(`openssl req -newkey rsa:2048 -nodes -subj "/CN=${name}" -keyout ${name}.key -out ${name}.csr`);
    run(`openssl x509 -req -in ${name}.csr -CA ${issuer}.pem -CAkey ${issuer}.key -CAcreateserial -days 2 -extfile ${name}.ext -out ${name}.pem`);
}

issue('root');
issue('intermediate', 'root');
issue('server', 'intermediate', false);
issue('client', 'intermediate', false);
issue('other-root');

/** As connections store CA certificates */
const stored = (name: string) => new X509Certificate(read(`${name}.pem`)).raw.toString('base64');
const names = (ca: string[]) => ca.map((cert) => new X509Certificate(Buffer.from(cert, 'base64')).subject);

/** A server presenting `chain`, as TAK Server does */
async function presenting(chain: string[]): Promise<{ url: string; close: () => void }> {
    const server = tls.createServer({
        key: read('server.key'),
        cert: chain.map((name) => read(`${name}.pem`)).join(''),
        requestCert: true,
        rejectUnauthorized: true,
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { url: `ssl://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('withRootCA adds the Root which signed the CA held', async () => {
    const server = await presenting(['server', 'intermediate', 'root']);
    const ca = await withRootCA([stored('intermediate')], server.url);
    server.close();

    assert.deepStrictEqual(names(ca), ['CN=intermediate', 'CN=root']);
});

test('withRootCA ignores a Root which signed nothing held', async () => {
    const server = await presenting(['server', 'intermediate', 'other-root']);
    const ca = await withRootCA([stored('intermediate')], server.url);
    server.close();

    assert.deepStrictEqual(names(ca), ['CN=intermediate']);
});

test('withRootCA does not connect when a Root is held already', async () => {
    const ca = [stored('intermediate'), stored('root')];

    assert.strictEqual(await withRootCA(ca, 'ssl://127.0.0.1:1'), ca);
});

test('withRootCA leaves the CAs as they are when the server cannot be reached', async (t) => {
    t.mock.method(console, 'warn', () => undefined);
    const ca = [stored('intermediate')];

    assert.strictEqual(await withRootCA(ca, 'ssl://127.0.0.1:1'), ca);
});

test('the downloaded files are AES-256 and open without the OpenSSL legacy provider', async () => {
    const server = await presenting(['server', 'intermediate', 'root']);
    const auth = { key: read('client.key'), cert: read('client.pem'), ca: [stored('intermediate')] };
    fs.writeFileSync(file('client.p12'), await generateClientP12(auth, 'client', 'secret'));
    fs.writeFileSync(file('trust.p12'), await generateTrustP12({ ...auth, ca: await withRootCA(auth.ca, server.url) }, 'trust', 'secret'));
    server.close();

    run('openssl pkcs12 -in client.p12 -passin pass:secret -nodes -out client-out.pem');
    run('openssl pkcs12 -in trust.p12 -passin pass:secret -nokeys -out trust-out.pem');

    for (const name of ['client.p12', 'trust.p12']) {
        // openssl reports the ciphers on stderr
        const info = run(`openssl pkcs12 -in ${name} -passin pass:secret -info -noout 2>&1`);
        assert.match(info, /AES-256-CBC/, name);
        assert.doesNotMatch(info, /RC2|TripleDES/, name);
    }

    assert.match(read('client-out.pem'), /PRIVATE KEY/);
    // Software which checks the whole chain accepts the server with this truststore
    assert.match(run('openssl verify -CAfile trust-out.pem -untrusted intermediate.pem server.pem'), /server\.pem: OK/);
});
