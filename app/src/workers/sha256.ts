/*
* Hashes a file in a worker, so that a gigabyte of hashing does not take the page's time.
* Used for downloaded offline packs through `hashPackFile` (utils/offline-pack-files.ts).
*/
import { sha256Ranged, sha256Stream } from '../utils/sha256.ts';

export type HashRequest = { url: string; size: number; ranged: boolean };
export type HashReply =
    | { type: 'progress'; bytes: number }
    | { type: 'done'; hex: string }
    | { type: 'error'; message: string };

// Often enough to show progress, rarely enough not to flood the page
const REPORT_EVERY_MS = 250;

export async function runHash(request: HashRequest, post: (reply: HashReply) => void): Promise<void> {
    let last = 0;
    const onProgress = (bytes: number) => {
        const now = Date.now();
        if (now - last < REPORT_EVERY_MS) return;
        last = now;
        post({ type: 'progress', bytes });
    };
    try {
        const { hex } = request.ranged
            ? await sha256Ranged(request.url, request.size, onProgress)
            : await sha256Stream(request.url, onProgress);
        post({ type: 'done', hex });
    } catch (err) {
        post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
}

// Only a worker answers messages
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
    self.addEventListener('message', (event: MessageEvent<HashRequest>) => {
        void runHash(event.data, (reply) => self.postMessage(reply));
    });
}
