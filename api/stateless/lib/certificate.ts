import { Static } from '@sinclair/typebox';
import { X509Certificate } from 'node:crypto';
import tls from 'node:tls';
import { isIP } from 'node:net';
import { ConnectionAuth } from '../../common/connection-config.js';
import { spawnSync } from 'child_process';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile, appendFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { CertificateResponse } from '../../common/types.js';

/**
 * TAK Server marks a client certificate as "channels enabled" by adding the
 * PKCS#9 Challenge Password OID to its Extended Key Usage extension
 */
export const CHANNELS_EKU_OID = '1.2.840.113549.1.9.7';

/**
 * The PKCS#12 format of the downloaded files. `-legacy` alone encrypts the certificates
 * with RC2-40, which OpenSSL 3 will not open without its legacy provider. With `-descert`
 * they are 3DES, which current tools and older TAK clients both read
 */
const P12_FORMAT = ['-legacy', '-descert'];

function isRoot(cert: X509Certificate): boolean {
    return cert.checkIssued(cert) && cert.verify(cert.publicKey);
}

/** The certificates a TAK Server presents when a client connects */
function presentedChain(url: URL, timeout: number): Promise<X509Certificate[]> {
    return new Promise((resolve, reject) => {
        const socket = tls.connect({
            host: url.hostname,
            port: Number(url.port),
            ...(isIP(url.hostname) ? {} : { servername: url.hostname }),
            // Only reading what is presented: a certificate is used if it signed one already held
            rejectUnauthorized: false,
        }, () => {
            const chain: X509Certificate[] = [];
            const seen = new Set<string>();
            let peer = socket.getPeerCertificate(true);
            while (peer?.raw && !seen.has(peer.fingerprint256)) {
                seen.add(peer.fingerprint256);
                chain.push(new X509Certificate(peer.raw));
                peer = peer.issuerCertificate;
            }
            resolve(chain);
            socket.destroy();
        });

        socket.setTimeout(timeout, () => socket.destroy(new Error('Timed out reading the TAK Server certificate chain')));
        // Also catches the server's complaint that no client certificate was sent
        socket.on('error', reject);
    });
}

/**
 * The CA certificates of a connection, with the Root CA added if it is missing.
 *
 * node-tak's `Credentials.generate()` keeps only the first two CAs of TAK Server's enrolment
 * response, so with a longer chain the Root is lost, and software which checks the whole chain
 * rejects the server. This also repairs connections which already hold such a certificate. The
 * Root is taken from what the server presents, and only if it signed one of the CAs already held
 *
 * @returns `ca` unchanged if it has a Root already, or none can be found
 */
export async function withRootCA(ca: string[], serverUrl: string, timeout = 5000): Promise<string[]> {
    const held: X509Certificate[] = [];
    for (const cert of ca) {
        try {
            held.push(new X509Certificate(Buffer.from(cert, 'base64')));
        } catch {
            // Reported when the truststore is generated
        }
    }

    if (!held.length || held.some(isRoot)) return ca;

    try {
        const roots = (await presentedChain(new URL(serverUrl), timeout)).filter((root) => {
            return isRoot(root) && held.some((cert) => cert.checkIssued(root) && cert.verify(root.publicKey));
        });

        return [...ca, ...roots.map((root) => root.raw.toString('base64'))];
    } catch (err) {
        console.warn('Failed to find the Root CA for a truststore', err);
        return ca;
    }
}

/**
 * Public metadata of an X509 certificate as returned by the Connection, Server & User APIs
 */
export function certificateMetadata(
    cert: string | X509Certificate,
): Static<typeof CertificateResponse> {
    const x509 = typeof cert === 'string' ? new X509Certificate(cert) : cert;

    return {
        subject: x509.subject,
        validFrom: x509.validFrom,
        validTo: x509.validTo,
        channels: (x509.keyUsage || []).includes(CHANNELS_EKU_OID),
    };
}

/**
 * Generates a PKCS#12 (PFX) file as a Buffer from PEM-encoded private key and certificate.
 * Relies on OpenSSL being available on the system.
 *
 * @param auth     - The connection authentication details containing key, cert, and optional CA certificates.
 * @param name     - The friendly name for the PKCS#12 entry.
 * @param password - Optional password to protect the PKCS#12 file. Defaults to an
 * @returns Buffer containing the PKCS#12 data.
 */
export async function generateClientP12(
    auth: Static<typeof ConnectionAuth>,
    name: string,
    password: string = '',
): Promise<Buffer> {
    const tmp = tmpdir();
    const rand = randomBytes(8).toString('hex');
    const keyPath = join(tmp, `key-${rand}.pem`);
    const certPath = join(tmp, `cert-${rand}.pem`);
    const p12Path = join(tmp, `out-${rand}.p12`);

    const paths = [keyPath, certPath, p12Path];

    try {
        await writeFile(keyPath, auth.key, { encoding: 'utf8' });
        await writeFile(certPath, auth.cert, { encoding: 'utf8' });

        const args = [
            'pkcs12',
            ...P12_FORMAT,
            '-export',
            '-in', certPath,
            '-inkey', keyPath,
            '-out', p12Path,
            '-name', name,
        ];

        if (auth.ca && auth.ca.length) {
            const output = [];

            for (const cert of auth.ca) {
                try {
                    const x509 = new X509Certificate(Buffer.from(cert, 'base64'));
                    output.push(x509.toString());

                    await appendFile(certPath, '\n' + x509.toString() + '\n');
                } catch (err) {
                    console.error('Invalid CA certificate provided, skipping:', err);
                }
            }

            const caPath = join(tmp, `key-${rand}.crt`);
            paths.push(caPath);
            await writeFile(caPath, output.join('\n'), { encoding: 'utf8' });
            args.push('-CAfile', caPath);
        }

        if (password) {
            args.push('-password', `pass:${password}`);
        } else {
            args.push('-password', 'pass:');
        }

        const res = spawnSync('openssl', args, { stdio: 'inherit' });

        if (res.error) {
            throw new Error('OpenSSL command failed');
        }

        return Buffer.from(await readFile(p12Path));
    } finally {
        for (const path of paths) {
            try {
                await unlink(path);
            } catch (err) {
                console.error(err);
            }
        }
    }
}

/**
 * Generates a PKCS#12 (PFX) for only the truststore information
 * Relies on OpenSSL being available on the system.
 *
 * @param auth     - The connection authentication details containing key, cert, and optional CA certificates.
 * @param name     - The friendly name for the PKCS#12 entry.
 * @param password - Optional password to protect the PKCS#12 file. Defaults to an
 * @returns Buffer containing the PKCS#12 data.
 */
export async function generateTrustP12(
    auth: Static<typeof ConnectionAuth>,
    name: string,
    password: string = '',
): Promise<Buffer> {
    const tmp = tmpdir();
    const rand = randomBytes(8).toString('hex');
    const p12Path = join(tmp, `out-${rand}.p12`);

    const paths = [p12Path];

    if (!auth.ca || !auth.ca.length) {
        throw new Error('No CA certificates provided for trust store generation');
    }

    const output = [];

    for (const cert of auth.ca) {
        try {
            const x509 = new X509Certificate(Buffer.from(cert, 'base64'));
            output.push(x509.toString());
        } catch (err) {
            console.error('Invalid CA certificate provided, skipping:', err);
        }
    }

    const caPath = join(tmp, `key-${rand}.crt`);
    paths.push(caPath);
    await writeFile(caPath, output.join('\n'), { encoding: 'utf8' });

    try {
        const args = [
            'pkcs12',
            ...P12_FORMAT,
            '-export',
            '-nokeys',
            '-in', caPath,
            '-out', p12Path,
            '-name', name,
        ];

        if (password) {
            args.push('-passout', `pass:${password}`);
        } else {
            args.push('-passout', 'pass:');
        }

        const res = spawnSync('openssl', args, { stdio: 'inherit' });

        if (res.error) {
            throw new Error('OpenSSL command failed');
        }

        return Buffer.from(await readFile(p12Path));
    } finally {
        for (const path of paths) {
            try {
                await unlink(path);
            } catch (err) {
                console.error(err);
            }
        }
    }
}
