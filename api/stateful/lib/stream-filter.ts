/*
* TAK.NZ: low-data filter for the CoT feed sent to one WebSocket client (TAK-NZ/CloudTAK#354).
*
* Feeds re-send things that do not move (ships at anchor, weather stations, cameras) every few seconds with a new
* `time`, `start` and `stale`. On a satellite link those repeats are most of the downlink. A client that asked for
* low-data mode gets the first message of every entity at once, and a repeat of it only when the copy the client
* holds is about to go stale. Anything that changed (position, name, remarks, icon, ...) is always sent.
*/
/** A repeat is passed on at the latest after this long, whatever the feature's own lifetime */
export const REFRESH_CAP_MS = 60_000;
/** The most entities one client's filter remembers; the oldest are forgotten first and so are simply sent again */
export const MAX_ENTRIES = 20_000;
/** Properties that change with every repeat of an otherwise identical message */
const VOLATILE = new Set(['time', 'start', 'stale', 'flow']);
/** Never held back: tasks, file transfers, alerts and casualty requests, and chat */
const NEVER_FILTERED = ['t-x', 'b-f-t', 'b-a', 'b-r-f-h-c'];
/** The parts of a GeoJSON feature the filter reads */
export interface FeatureLike {
    id?: unknown;
    geometry?: unknown;
    properties?: unknown;
}
export interface StreamEntry {
    id: string;
    /** What the message says, without the properties that change on every repeat */
    sig: string;
    /** How long the client is told to keep it (stale minus start) */
    lifetimeMs: number;
}
/** What the filter needs to know about a message, or null for one that is always sent */
export function describeFeature(feat: FeatureLike): StreamEntry | null {
    const props = feat.properties as Record<string, unknown> | undefined;
    if (!props || feat.id === undefined || feat.id === null) return null;
    const type = typeof props.type === 'string' ? props.type : '';
    if (props.chat || NEVER_FILTERED.some((prefix) => type.startsWith(prefix))) return null;
    const lifetimeMs = Date.parse(String(props.stale)) - Date.parse(String(props.start));
    // Without a lifetime there is no telling when the client's copy runs out
    if (!Number.isFinite(lifetimeMs) || lifetimeMs <= 0) return null;
    const rest: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
        if (!VOLATILE.has(key)) rest[key] = value;
    }
    return { id: String(feat.id as string | number), sig: JSON.stringify([feat.geometry, rest]), lifetimeMs };
}
interface Seen {
    sig: string;
    sentAt: number;
    refreshMs: number;
}
export class StreamFilter {
    private seen = new Map<string, Seen>();
    private now: () => number;
    constructor(now: () => number = Date.now) {
        this.now = now;
    }
    /** @returns true when the message is to be sent to the client */
    pass(entry: StreamEntry | null): boolean {
        if (!entry) return true;
        const at = this.now();
        const prev = this.seen.get(entry.id);
        if (prev && prev.sig === entry.sig && at < prev.sentAt + prev.refreshMs) return false;
        // Insert again so the least recently sent entity is first in line to be forgotten
        this.seen.delete(entry.id);
        this.seen.set(entry.id, {
            sig: entry.sig,
            sentAt: at,
            // Half the lifetime leaves the client time to receive the refresh before its copy goes stale
            refreshMs: Math.min(entry.lifetimeMs / 2, REFRESH_CAP_MS),
        });
        if (this.seen.size > MAX_ENTRIES) {
            const oldest = this.seen.keys().next();
            if (!oldest.done) this.seen.delete(oldest.value);
        }
        return true;
    }
    /** Forget everything, so the next message of every entity is sent. For when the client has dropped its copies */
    clear(): void {
        this.seen.clear();
    }
    get size(): number {
        return this.seen.size;
    }
}
