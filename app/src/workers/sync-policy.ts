/*
* When to run the full sync after a gap in the connection.
*
* Every time the WebSocket reopens, and every time the app is brought back to the foreground, the worker used
* to start a full sync of ten data types. On a link that drops and returns often, such as a satellite or a weak
* cell edge, that repeats the same downloads again and again and competes with the position traffic.
*
* After a short gap most of that is not needed: the sync trigger that fires when the socket opens already
* pushes the feature outbox and refreshes the subscribed Data Syncs. So the full sync runs only when the last
* successful one is old enough, and at most once in a while. What changes while disconnected and is never
* replayed (channel membership, chat rooms) is refreshed by a light sync every time, because it is cheap and a
* stale channel list is worse than a stale overlay list.
*
* The first full sync after the app starts is not decided here (AtlasSync.start() always runs it).
*/

/** A full sync that succeeded this recently is not repeated after a reconnect or a resume */
export const SHORT_GAP_MS = 10 * 60 * 1000;
/** At most one automatic full sync is started in this window, so a flapping link cannot start one per reconnect */
export const FULL_SYNC_THROTTLE_MS = 2 * 60 * 1000;

export type GapReason = 'reconnect' | 'resume';
export type GapOutcome = 'full' | 'light';

/** What the policy needs from AtlasSync */
export interface FullSyncSource {
    /** When the last full sync finished, whether or not it succeeded */
    lastSync: number | null;
    /** What failed in the last full sync, empty when it was fully successful */
    lastErrors: string[];
    fullSync(): Promise<void>;
}

/**
 * Pure decision. A full sync is due when there has never been a successful one or the last one is older than
 * SHORT_GAP_MS, and none was started within FULL_SYNC_THROTTLE_MS. A sync that finished with errors is not a
 * success, so it does not hold the next one back for the whole gap, only for the throttle window.
 */
export function decideGapSync(input: { now: number; lastSuccess: number | null; lastAttempt: number | null }): GapOutcome {
    const stale = input.lastSuccess === null || input.now - input.lastSuccess >= SHORT_GAP_MS;
    const throttled = input.lastAttempt !== null && input.now - input.lastAttempt < FULL_SYNC_THROTTLE_MS;

    return stale && !throttled ? 'full' : 'light';
}

/**
 * The part of the full sync that must not wait: channel membership and chat rooms change on the server and are
 * announced only over the WebSocket, with no replay for a client that was away
 */
export async function lightSync(): Promise<void> {
    const [{ default: GroupManager }, { default: Chatroom }] = await Promise.all([
        import('../base/group.ts'),
        import('../base/chatroom.ts'),
    ]);

    const results = await Promise.allSettled([GroupManager.sync(), Chatroom.sync()]);
    for (const result of results) {
        if (result.status === 'rejected') console.error('Light sync failed', result.reason);
    }
}

export class FullSyncGate {
    private lastSuccess: number | null = null;
    private lastAttempt: number | null = null;
    private seen: number | null = null;

    constructor(
        private readonly sync: FullSyncSource,
        private readonly clock: () => number = Date.now,
        private readonly light: () => Promise<void> = lightSync,
    ) {}

    /** Pick up a full sync that finished since the last look, however it was started */
    private observe(): void {
        const done = this.sync.lastSync;
        if (done === null || done === this.seen) return;

        this.seen = done;
        if (this.sync.lastErrors.length === 0) this.lastSuccess = done;
    }

    /** Run the full sync if it is due, the light sync otherwise */
    async afterGap(reason: GapReason): Promise<GapOutcome> {
        this.observe();

        const now = this.clock();
        const outcome = decideGapSync({ now, lastSuccess: this.lastSuccess, lastAttempt: this.lastAttempt });

        if (outcome === 'light') {
            console.debug(`Sync after ${reason}: full sync not due (last success ${this.lastSuccess === null ? 'never' : `${Math.round((now - this.lastSuccess) / 1000)} s ago`}), running the light sync`);
            await this.light();
            return outcome;
        }

        this.lastAttempt = now;
        try {
            await this.sync.fullSync();
        } finally {
            this.observe();
        }
        return outcome;
    }
}

const gates = new WeakMap<FullSyncSource, FullSyncGate>();

/** One gate per AtlasSync, so the reconnect path and the resume path share what they know */
export function syncAfterGap(sync: FullSyncSource, reason: GapReason): Promise<GapOutcome> {
    let gate = gates.get(sync);
    if (!gate) {
        gate = new FullSyncGate(sync);
        gates.set(sync, gate);
    }
    return gate.afterGap(reason);
}
