import type { DBFeature, DBSubscriptionFeature } from '../database.ts';

/**
 * Features of the Data Syncs the user is subscribed to live in their own table, apart from the features
 * received live, so a plugin that reads only `db.feature` never sees a marker once it is filed in a Data Sync.
 * These helpers give the plugin API an opt-in view of both.
 */

/** When the feature was last reported, from the CoT's own time. 0 when it has none */
function reported(properties: DBFeature['properties'] | undefined): number {
    const time = Date.parse(String(properties?.time ?? properties?.start ?? ''));
    return Number.isNaN(time) ? 0 : time;
}

/** A Data Sync row in the shape plugins already read */
export function asFeature(row: DBSubscriptionFeature): DBFeature {
    return {
        id: row.id,
        path: row.path,
        mission: row.mission,
        properties: row.properties,
        geometry: row.geometry,
        synced: row.synced,
        attempts: row.attempts,
        error: row.error,
    };
}

/**
 * Live features and Data Sync features as one list. A feature held in both appears once, as the copy
 * that was reported most recently, and the Data Sync copy on a tie. Deleted Data Sync rows are left out.
 */
export function mergeFeatures(live: DBFeature[], mission: DBSubscriptionFeature[]): DBFeature[] {
    const merged = new Map<string, DBFeature>(live.map((feature) => [feature.id, feature]));

    for (const row of mission) {
        if (row.deleted) continue;

        const have = merged.get(row.id);
        if (!have || reported(row.properties) >= reported(have.properties)) merged.set(row.id, asFeature(row));
    }

    return [...merged.values()];
}
