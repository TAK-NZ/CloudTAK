/*
* Refresh a subscribed Data Sync after the connection came back, without downloading it again when nothing changed.
*
* The sync trigger that fires every time the WebSocket opens refreshes every subscribed Data Sync. A full
* refresh is six requests that include the whole feature collection, so it costs about 1.6 KB per feature
* (159 KB for a Data Sync of 82 features, 21 KB gzipped) every time, for every Data Sync, however short the gap.
*
* The changes feed answers "did anything change since then?" in under 100 bytes when the answer is no, and it
* lists feature additions, edits and removals as well as files. So: ask first, and download only when there is
* something to download. A full refresh still happens when we have never refreshed this Data Sync, when the
* last full refresh is old (a safety net for anything the feed does not report, such as a changed description),
* when the gap is longer than the feed's window, and whenever the question itself fails.
*
* Pending local edits are always pushed first, as before, because that is the user's own unsent work.
*/
import { db } from '../database.ts';
import { server } from '../std.ts';

/** A full refresh is done at least this often, whatever the changes feed says */
export const FULL_REFRESH_AFTER_MS = 6 * 60 * 60 * 1000;
/** The changes feed is only asked about gaps up to this long; the app's own changes window is the same */
export const MAX_PROBE_GAP_MS = 7 * 24 * 60 * 60 * 1000;
/** Added to the gap so a change made while the last refresh was running is not missed */
export const PROBE_OVERLAP_S = 60;

const CHECKED = 'datasync-checked:';
const FULL = 'datasync-full:';

export type RefreshOutcome = 'full' | 'unchanged';

/** What the refresh needs from a Subscription */
export interface RefreshableMission {
    guid: string;
    feature: { push(): Promise<unknown> };
    change: { headers(): Record<string, string> };
    refresh(opts?: { refreshMission?: boolean }): Promise<void>;
    refreshRole(): Promise<unknown>;
}

async function stamp(key: string): Promise<number | undefined> {
    try {
        return (await db.cache.get(key))?.updated;
    } catch {
        return undefined;
    }
}

async function remember(key: string, at: number): Promise<void> {
    try {
        await db.cache.put({ key, updated: at });
    } catch (err) {
        // The next refresh is then a full one, which is only slower
        console.warn(`Could not remember when ${key} was refreshed`, err);
    }
}

/** True when the changes feed lists nothing since `sinceS` seconds ago. Any failure counts as "do not know" */
async function nothingChanged(sub: RefreshableMission, sinceS: number): Promise<boolean> {
    try {
        const { data, error } = await server.GET('/api/marti/missions/{:guid}/changes', {
            params: {
                path: { ':guid': sub.guid },
                query: { secago: sinceS, squashed: true },
            },
            headers: sub.change.headers(),
        });
        if (error || !data) return false;

        const list = (data as unknown as { data?: unknown[] }).data;
        return Array.isArray(list) && list.length === 0;
    } catch {
        return false;
    }
}

export async function refreshSubscribedMission(sub: RefreshableMission, clock: () => number = Date.now): Promise<RefreshOutcome> {
    // push() never rejects; failures stay pending for the next trigger
    await sub.feature.push();

    const started = clock();
    const [checked, full] = await Promise.all([stamp(CHECKED + sub.guid), stamp(FULL + sub.guid)]);

    const probeable = checked !== undefined
        && full !== undefined
        && started - full < FULL_REFRESH_AFTER_MS
        && started - checked < MAX_PROBE_GAP_MS;

    if (probeable && await nothingChanged(sub, Math.ceil((started - checked) / 1000) + PROBE_OVERLAP_S)) {
        // Changes to who may do what are announced only over the WebSocket, so ask for the role, a few bytes
        await sub.refreshRole();
        await remember(CHECKED + sub.guid, started);
        return 'unchanged';
    }

    // SubscriptionFeature.refresh() posts Mission_Change_Feature so the main thread repaints the mission overlay
    await sub.refresh({ refreshMission: true });
    await Promise.all([remember(CHECKED + sub.guid, started), remember(FULL + sub.guid, started)]);
    return 'full';
}
