/*
* What the Offline Maps screen shows, apart from the drawing: which packs are folded under an installed one,
* how long a download takes, and how fast the current link is.
*/
import type { DBOfflinePack } from '../../database.ts';
import { packBasemaps } from '../../utils/offline-pack-files.ts';
import type { OfflineCatalogBasemap, OfflinePack } from '../../utils/offline-packs.ts';

/** The basemaps in the order the dropdown shows them: by name, with numbers read as numbers, so "2 - A" comes before "10 - A" */
export function sortByName<T extends { id: number, name: string }>(items: Array<T>): Array<T> {
    return [...items].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) || a.id - b.id);
}
/** A satellite link, as the screen assumes it when the system does not say how fast it is: 250 kbit/s */
export const SATELLITE_BYTES_PER_SECOND = 31_250;
/** A link slower than this shows the time each pack would take */
export const SLOW_LINK_BYTES_PER_SECOND = 250_000;

type Bounds = ArrayLike<number>;

function area(bounds: Bounds): number {
    return (bounds[2] - bounds[0]) * (bounds[3] - bounds[1]);
}

/** One area lies entirely within another. A tenth of a degree is allowed for the rounding of the stored bounds */
export function contains(outer: Bounds, inner: Bounds, slack = 0.1): boolean {
    return inner[0] >= outer[0] - slack && inner[1] >= outer[1] - slack && inner[2] <= outer[2] + slack && inner[3] <= outer[3] + slack;
}

export type PackRow =
    | { kind: 'pack'; pack: OfflinePack }
    | { kind: 'covered'; by: OfflinePack; packs: Array<OfflinePack> };

export type PackSection = { group: string; rows: Array<PackRow> };

/**
 * The packs of a basemap by group. A pack that is not on the device, and whose whole area lies within a pack that is,
 * is folded into one "covered by" row at the end of its group: there is nothing left to download for it.
 */
export function arrange(packs: Array<OfflinePack>, installed: Set<string>, busy: Set<string>): Array<PackSection> {
    const sections: Array<PackSection> = [];
    const section = (group: string) => {
        let found = sections.find((s) => s.group === group);
        if (!found) {
            found = { group, rows: [] };
            sections.push(found);
        }
        return found;
    };
    const covers = packs.filter((pack) => installed.has(pack.tileset));
    const folded = new Map<string, { by: OfflinePack; packs: Array<OfflinePack>; group: string }>();
    for (const pack of packs) {
        if (!pack.available) continue;
        const kept = installed.has(pack.tileset) || busy.has(pack.tileset);
        const by = kept ? undefined : covers
            .filter((other) => other.tileset !== pack.tileset && area(other.bounds) > area(pack.bounds) && contains(other.bounds, pack.bounds))
            .sort((a, b) => area(a.bounds) - area(b.bounds))[0];
        if (by) {
            const entry = folded.get(by.tileset) ?? { by, packs: [], group: pack.group };
            entry.packs.push(pack);
            folded.set(by.tileset, entry);
        } else {
            section(pack.group).rows.push({ kind: 'pack', pack });
        }
    }
    for (const entry of folded.values()) section(entry.group).rows.push({ kind: 'covered', by: entry.by, packs: entry.packs });
    return sections;
}

/** "9 min", "2 h 11 min", "1 d 4 h" */
export function formatDuration(seconds: number): string {
    const minutes = Math.max(1, Math.round(seconds / 60));
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    if (hours < 48) return `${hours} h ${minutes % 60} min`;
    return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

/** Seconds a download has left, from how far it got since this screen first saw it. Undefined while there is too little to go on */
export function secondsLeft(progress: number, from: { at: number; progress: number }, now: number): number | undefined {
    const done = progress - from.progress;
    const elapsed = (now - from.at) / 1000;
    if (done <= 0 || elapsed < 3) return undefined;
    return (1 - progress) * elapsed / done;
}

export type Link = {
    /** wifi, cellular, satellite, other */
    kind: 'wifi' | 'cellular' | 'satellite' | 'ethernet' | 'none' | 'other';
    /** Bytes per second, when the link is slow enough that times are worth showing */
    slowRate?: number;
};

type ConnectionInfo = { downlink?: number };

/** The kind of link, and its speed when it is slow */
export function describeLink(type: string | undefined, ultraConstrained: boolean | null | undefined, connection?: ConnectionInfo): Link {
    const kind = ultraConstrained || type === 'SATELLITE' ? 'satellite'
        : type === 'WIFI' ? 'wifi'
            : type === 'CELLULAR' ? 'cellular'
                : type === 'ETHERNET' ? 'ethernet'
                    : type === 'NONE' ? 'none' : 'other';
    if (kind === 'satellite') return { kind, slowRate: SATELLITE_BYTES_PER_SECOND };
    const measured = connection?.downlink ? connection.downlink * 125_000 : undefined;
    return { kind, slowRate: measured !== undefined && measured < SLOW_LINK_BYTES_PER_SECOND ? measured : undefined };
}

export function linkLabel(link: Link): string {
    return {
        wifi: 'Connected over Wi-Fi',
        cellular: 'Connected over mobile data',
        satellite: 'Connected over satellite',
        ethernet: 'Connected over a cable',
        none: 'Not connected',
        other: 'Connected',
    }[link.kind];
}

/** Whether a download can start now with this setting */
export function canStartNow(link: Link, wifiOnly: boolean): boolean {
    if (link.kind === 'none') return false;
    return !wifiOnly || link.kind === 'wifi' || link.kind === 'ethernet';
}

/** Bytes of the packs on the device */
export function installedBytes(rows: Array<Pick<DBOfflinePack, 'state' | 'size'>>): number {
    return rows.filter((row) => row.state === 'complete').reduce((sum, row) => sum + row.size, 0);
}

/** The catalog of this device alone, for when the server cannot be asked: the packs that are here, to delete or look at */
export function catalogFromDevice(rows: Array<DBOfflinePack>): Array<OfflineCatalogBasemap> {
    const items = new Map<number, OfflineCatalogBasemap>();
    // A pack serves every basemap it lists, but only the one it was downloaded through is named on the row
    const names = new Map(rows.map((row) => [row.basemap, row.basemap_name]));
    for (const row of rows) {
        if (row.state !== 'complete') continue;
        for (const basemap of packBasemaps(row)) {
            const item = items.get(basemap) ?? {
                id: basemap,
                name: names.get(basemap) ?? `Basemap #${basemap}`,
                type: row.basemap_type ?? (row.tile_type === 'mvt' ? 'vector' : 'raster'),
                attribution: null,
                packs: [],
            };
            item.packs.push({
                tileset: row.tileset,
                label: row.label,
                group: row.group,
                available: true,
                size: row.size,
                updated: null,
                source_date: row.source_date,
                sha256: row.sha256,
                tile_type: row.tile_type,
                bounds: row.bounds,
                minzoom: row.minzoom,
                maxzoom: row.maxzoom,
                layers: row.layers,
            });
            items.set(basemap, item);
        }
    }
    return [...items.values()];
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Dec 2026" from a source date such as 2026-12-01 */
export function monthYear(date: string | null): string {
    const match = /^(\d{4})-(\d{2})/.exec(date ?? '');
    return match && MONTHS[Number(match[2]) - 1] ? `${MONTHS[Number(match[2]) - 1]} ${match[1]}` : 'on this device';
}
