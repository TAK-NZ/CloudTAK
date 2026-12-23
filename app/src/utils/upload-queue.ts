/*
* Pure helpers of the upload queue (TAK-NZ/CloudTAK#355): how big a chunk is, when to try again, what to tell the person.
* The queue itself is base/upload-outbox.ts.
*/
import type { DBUpload } from '../database.ts';

/** Stored bytes are kept in blocks of this size, so a large file is never one big buffer */
export const UPLOAD_BLOCK_BYTES = 256 * 1024;
export const MIN_CHUNK_BYTES = 16 * 1024;
export const MAX_CHUNK_BYTES = 512 * 1024;
/** What a chunk costs on a link nobody has measured yet. Small, so the first answer comes quickly */
export const FIRST_CHUNK_BYTES = 32 * 1024;
/** A chunk should take about this long, so a slow link answers well inside the request timeout */
export const CHUNK_TARGET_SECONDS = 8;
export const RETRY_BASE_MS = 30_000;
export const RETRY_MAX_MS = 5 * 60_000;
/** The largest file the server accepts. The same number as `MAX_UPLOAD_BYTES` in the API */
export const MAX_UPLOAD_BYTES = 100 * 1000 * 1000;
/** On a constrained link a file this big asks first */
export const LARGE_UPLOAD_BYTES = 1_000_000;
/** Where the last measured speed is kept, for the screens that estimate a time */
export const UPLOAD_RATE_KEY = 'upload::rate';
/** A sent upload stays in the list this long */
export const SENT_KEEP_MS = 24 * 60 * 60 * 1000;

/**
 * Bytes for the next chunk, from how fast the last one went (bytes per second). With no measurement yet a small chunk
 * goes first. A slow link gets small chunks, a good one large chunks.
 */
export function nextChunkBytes(bytesPerSecond: number | undefined): number {
    if (!bytesPerSecond || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return FIRST_CHUNK_BYTES;
    const wanted = Math.round(bytesPerSecond * CHUNK_TARGET_SECONDS);
    return Math.min(MAX_CHUNK_BYTES, Math.max(MIN_CHUNK_BYTES, wanted));
}

/** Smooth the speed so one fast or slow chunk does not swing the next one */
export function smoothRate(previous: number | undefined, bytes: number, ms: number): number {
    const now = bytes / Math.max(ms, 1) * 1000;
    if (!previous) return now;
    return previous * 0.6 + now * 0.4;
}

/** Wait before the next try, doubling from 30 s to 5 min with each failure in a row */
export function retryDelayMs(failures: number): number {
    if (failures <= 1) return RETRY_BASE_MS;
    return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (failures - 1));
}

/** Seconds to send `bytes` at `bytesPerSecond`, or undefined when the speed is not known */
export function estimateSeconds(bytes: number, bytesPerSecond: number | undefined): number | undefined {
    if (!bytesPerSecond || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return undefined;
    return bytes / bytesPerSecond;
}

/** "about 80 minutes", "about 2 hours", "under a minute" */
export function durationText(seconds: number): string {
    if (seconds < 60) return 'under a minute';
    const minutes = Math.round(seconds / 60);
    if (minutes < 90) return `about ${minutes} minutes`;
    const hours = Math.round(seconds / 3600 * 10) / 10;
    return `about ${hours} hours`;
}

/** Still to be sent: the person sees these as waiting */
export function isPendingUpload(row: Pick<DBUpload, 'state'>): boolean {
    return row.state === 'waiting' || row.state === 'sending' || row.state === 'held';
}

/** Bytes as a person reads them */
export function bytesText(bytes: number): string {
    if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
    if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(bytes >= 1e7 ? 0 : 1)} MB`;
    if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
    return `${bytes} B`;
}

export function percentOf(row: Pick<DBUpload, 'offset' | 'size'>): number {
    if (!row.size) return 0;
    return Math.min(100, Math.floor(row.offset / row.size * 100));
}

export type UploadTone = 'wait' | 'send' | 'done' | 'fail';

/** One line for an upload, and how to colour it */
export function describeUpload(row: DBUpload, fmt: (ms: number) => string): { text: string, tone: UploadTone } {
    switch (row.state) {
        case 'sending':
            return { text: `Sending, ${percentOf(row)}% (${bytesText(row.offset)} of ${bytesText(row.size)})`, tone: 'send' };
        case 'sent':
            return { text: row.sent ? `Sent ${fmt(row.sent)}` : 'Sent', tone: 'done' };
        case 'failed':
            return { text: row.error ? `Refused: ${row.error}` : 'Could not be sent', tone: 'fail' };
        case 'held':
            return {
                text: row.held === 'wifi' ? `Waiting for Wi-Fi · ${bytesText(row.size)}` : `Waiting for you · ${bytesText(row.size)}`,
                tone: 'wait',
            };
        default:
            return {
                text: row.attempts ? `Waiting for a connection · tried ${row.attempts} ${row.attempts === 1 ? 'time' : 'times'}` : 'Waiting to send',
                tone: 'wait',
            };
    }
}
