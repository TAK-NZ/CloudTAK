import { Type } from '@sinclair/typebox';
import type { Static } from '@sinclair/typebox';
import { TAKGroup, TAKRole } from '@tak-ps/node-tak/lib/api/types';
import type { Profile } from '../../common/types.js';
import { profileUid } from '../../common/control/takserver.js';

/**
 * A number or `null` that stays `null`. Request validation coerces types, and in a
 * `Type.Union` of Number & Null the Number comes first, turning `null` into 0 -
 * which reads as stopped, due north, sea level or 1970
 */
const NullableNumber = Type.Unsafe<number | null>({ type: ['number', 'null'] });

export const ProfileLocationBody = Type.Object({
    longitude: Type.Number(),
    latitude: Type.Number(),
    altitude: Type.Optional(NullableNumber),
    accuracy: Type.Optional(NullableNumber),
    altitudeAccuracy: Type.Optional(NullableNumber),
    speed: Type.Optional(NullableNumber),
    bearing: Type.Optional(NullableNumber),
    time: Type.Optional(NullableNumber),
});

/** The native location layer sends how often it reports in this header (milliseconds); its body is fixed */
export const LOCATION_INTERVAL_HEADER = 'x-location-interval';

const MIN_STALE_MS = 60_000;
const STALE_INTERVALS = 3;
const MAX_INTERVAL_MS = 10 * 60_000;

/**
 * How long a position stays valid: a minute, or three reporting intervals when the device reports less often
 * (low-data mode). A missing, unparsable or absurd interval means a minute.
 */
export function selfStaleMs(interval: unknown): number {
    const ms = Number(interval);
    if (!Number.isFinite(ms) || ms <= 0) return MIN_STALE_MS;
    return Math.max(MIN_STALE_MS, Math.min(ms, MAX_INTERVAL_MS) * STALE_INTERVALS);
}

/**
 * A Profile with a manual location reports that location - a device fix
 * submitted for it is never forwarded
 */
export function resolveSelfLocation(
    profile: Partial<Pick<Static<typeof Profile>, 'tak_loc'>>,
    body: Static<typeof ProfileLocationBody>,
): { body: Static<typeof ProfileLocationBody>; source: 'gps' | 'manual' | 'none' } {
    const manual = profile.tak_loc?.coordinates;

    if (manual && manual.length >= 2 && Number.isFinite(manual[0]) && Number.isFinite(manual[1])) {
        return {
            body: { longitude: manual[0], latitude: manual[1], time: body.time },
            source: 'manual',
        };
    }

    return {
        body,
        source: body.longitude === 0 && body.latitude === 0 ? 'none' : 'gps',
    };
}

/**
 * Type reported for the user's own position - always the TAK team member type.
 * `profile.tak_type` is the Default Point Type for features the user creates
 * and is a 2525 SIDC, which would render the user as a MIL-STD symbol instead
 * of a team skittle in native clients
 */
export const SELF_COT_TYPE = 'a-f-G-E-V-C';

export function selfLocationFeature(
    username: string,
    profile: Partial<
        Pick<Static<typeof Profile>, 'tak_callsign' | 'tak_remarks' | 'tak_group' | 'tak_role' | 'tak_custom_role'>
        & { tak_custom_role_abbreviation: string }
    >,
    body: Static<typeof ProfileLocationBody>,
    intervalMs?: unknown,
) {
    const now = typeof body.time === 'number' ? new Date(body.time) : new Date();
    const stale = new Date(now.getTime() + selfStaleMs(intervalMs));
    const callsign = profile.tak_callsign || 'Unknown';
    const uid = profileUid(username);

    return {
        id: uid,
        type: 'Feature' as const,
        path: '/',
        properties: {
            callsign,
            type: SELF_COT_TYPE,
            how: 'm-g',
            time: now.toISOString(),
            start: now.toISOString(),
            stale: stale.toISOString(),
            center: [body.longitude, body.latitude],
            remarks: profile.tak_remarks || '',
            ...(typeof body.accuracy === 'number' && { ce: body.accuracy }),
            ...(typeof body.speed === 'number' && { speed: body.speed }),
            ...(typeof body.bearing === 'number' && { course: body.bearing }),
            droid: callsign,
            contact: { endpoint: '*:-1:stcp', callsign },
            group: {
                name: profile.tak_group || TAKGroup.CYAN,
                role: profile.tak_role || TAKRole.TEAM_MEMBER,
                ...(profile.tak_custom_role && profile.tak_custom_role_abbreviation ? {
                    customRole: profile.tak_custom_role,
                    customRoleAbbreviation: profile.tak_custom_role_abbreviation,
                } : {}),
            },
        },
        geometry: {
            type: 'Point' as const,
            // 9999999 is CoT's "unknown height" - a 0 would read as sea level
            coordinates: [body.longitude, body.latitude, body.altitude ?? 9999999],
        },
    };
}
