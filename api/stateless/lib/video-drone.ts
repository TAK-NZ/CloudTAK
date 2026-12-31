/*
 * TAK.NZ: the marker of a drone whose video is relayed into a video lease (TAK-NZ/CloudTAK#440).
 */
import { Type, Static } from '@sinclair/typebox';
import { egm96ToEllipsoid } from 'egm96-universal';

/** A marker not renewed for this long is stale: the relay stopped, or the telemetry did */
export const DRONE_STALE_MS = 20_000;

/** Friendly, air, military, rotary wing, unmanned */
export const DRONE_COT_TYPE = 'a-f-A-M-H-Q';

const Degrees = (minimum: number, maximum: number) => Type.Number({ minimum, maximum });

export const DronePositionBody = Type.Object({
    latitude: Degrees(-90, 90),
    longitude: Degrees(-180, 180),
    altitudeHae: Type.Optional(Type.Number({ description: 'Metres above the WGS84 ellipsoid' })),
    altitudeMsl: Type.Optional(Type.Number({ description: 'Metres above mean sea level' })),
    azimuth: Type.Optional(Degrees(0, 360)),
    elevation: Type.Optional(Degrees(-180, 180)),
    fov: Type.Optional(Degrees(0, 180)),
    vfov: Type.Optional(Degrees(0, 180)),
    range: Type.Optional(Type.Number({ minimum: 0, maximum: 100_000 })),
});

/** What the marker takes from the lease */
export interface DroneLease {
    path: string;
    name: string;
    channel: string;
    /** The lease's read link, which plays the video */
    url?: string;
}

/** Height above the ellipsoid, which CoT uses. 9999999 is CoT's "unknown height" */
function height(body: Static<typeof DronePositionBody>): number {
    if (body.altitudeHae !== undefined) return body.altitudeHae;
    if (body.altitudeMsl !== undefined) return egm96ToEllipsoid(body.latitude, body.longitude, body.altitudeMsl);
    return 9999999;
}

/** No course is set: maps turn a symbol by it, which tips an air symbol over. The cone shows the direction */
export function droneFeature(lease: DroneLease, body: Static<typeof DronePositionBody>, now = new Date()) {
    // a cone needs a direction and a width
    const sensor = body.azimuth !== undefined && body.fov !== undefined
        ? {
            type: 'Camera',
            azimuth: Math.round(body.azimuth),
            fov: Math.round(body.fov),
            ...(body.vfov !== undefined && { vfov: Math.round(body.vfov) }),
            ...(body.elevation !== undefined && { elevation: Math.round(body.elevation) }),
            ...(body.range !== undefined && { range: Math.round(body.range) }),
        }
        : undefined;

    return {
        // one marker per lease, however often the relay restarts
        id: `drone-${lease.path}`,
        type: 'Feature' as const,
        path: '/',
        properties: {
            callsign: lease.name,
            type: DRONE_COT_TYPE,
            how: 'm-g',
            time: now.toISOString(),
            start: now.toISOString(),
            stale: new Date(now.getTime() + DRONE_STALE_MS).toISOString(),
            center: [body.longitude, body.latitude],
            remarks: 'Drone video relayed with CloudTAK',
            ...(sensor && { sensor }),
            ...(lease.url && { video: { url: lease.url } }),
            // the lease's channel only
            dest: [{ group: lease.channel }],
        },
        geometry: {
            type: 'Point' as const,
            coordinates: [body.longitude, body.latitude, height(body)],
        },
    };
}
