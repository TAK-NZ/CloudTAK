import { createHmac } from 'node:crypto';

/**
 * The SRT passphrase of a lease.
 *
 * SRT only encrypts when both ends use a passphrase, and MediaMTX takes it from the path
 * configuration, which media-infra sets. One value per lease is derived from the signing
 * secret CloudTAK and media-infra already share, so nothing is stored and both sides
 * compute the same value. The derivation has to stay identical to
 * docker-container/lib/srt-passphrase.ts in media-infra: both test suites pin the same value.
 *
 * Hex keeps it to characters that survive a URL query (and ATAK's URL parser) unchanged;
 * 32 characters sit inside SRT's 10 to 79 character limit.
 */
export function srtPassphrase(secret: string, path: string): string {
    return createHmac('sha256', secret)
        .update(`srt-passphrase:${path}`)
        .digest('hex')
        .slice(0, 32);
}
