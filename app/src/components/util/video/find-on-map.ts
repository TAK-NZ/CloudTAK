/**
 * The markers around what a camera sees, as this tab's map has them: what is
 * hidden on the map is left out
 */
import type { Correction } from './camera.ts';
import type { Telemetry } from './klv.ts';
import type { SightedPoint } from './marker-layout.ts';
import { useMapStore } from '../../../stores/map.ts';
import OverlayManager from '../../../base/overlay.ts';
import { FeatureVisibility, GENERAL_SOURCE_ID } from '../../../stores/modules/feature-visibility.ts';

/** @returns undefined if there is no map to ask */
export type FindMarkers = (
    telemetry: Telemetry,
    aspect: number | undefined,
    correction: Correction
) => Promise<SightedPoint[] | undefined>;

/** True if the marker, or a folder it is in, has been hidden from the map */
function isHidden(point: SightedPoint, source: string): boolean {
    if (FeatureVisibility.isFeatureHidden(point.id)) return true;
    const parts = point.path.split('/').filter(Boolean);
    return parts.some((_, i) => FeatureVisibility.isPathHidden(source, `/${parts.slice(0, i + 1).join('/')}/`));
}

export async function findOnMap(
    telemetry: Telemetry,
    aspect: number | undefined,
    correction: Correction
): Promise<SightedPoint[]> {
    const overlays = OverlayManager.loaded.filter((o) => !o._destroyed && o.visible);
    const general = overlays.some((o) => String(o.id) === GENERAL_SOURCE_ID);
    const missions = new Map(overlays
        .filter((o) => o.mode === 'mission' && o.mode_id)
        .map((o) => [o.mode_id!, String(o.id)]));

    const found = await useMapStore().worker.db.inView(
        telemetry, aspect, Array.from(missions.keys()), correction
    );

    return found.filter((point) => {
        if (!point.mission) return general && !isHidden(point, GENERAL_SOURCE_ID);
        return !isHidden(point, missions.get(point.mission)!);
    });
}
