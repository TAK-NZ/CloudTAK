/**
 * node-cot (14.64.0, https://github.com/dfpc-coe/node-cot/issues/144) carries detail elements it has no handler for
 * through GeoJSON as `properties.extensions`: `to_geojson` returns the ones named in its `extensions` option, and
 * `from_geojson` writes them back, with no option.
 *
 * This module is the policy around that. Only the elements in `EXTENSION_ELEMENTS` are carried, in both directions and
 * whatever a client sends, within a size and depth limit, since node-cot has neither. It also rebuilds the CoT type of a
 * WASP marker and gives WASP `other` markers an icon, which node-cot knows nothing about.
 *
 * Every conversion that should keep the elements goes through `cotToFeature`, `featureToCot` or `missionFeatures`
 * instead of calling CoTParser directly.
 */
import { CoTParser } from '@tak-ps/node-cot';
import type CoT from '@tak-ps/node-cot';
import type { TAKAPI } from '@tak-ps/node-tak';
import { waspOtherIcon } from './wasp-icons.js';

/**
 * Detail element names that are carried. Anything not listed is ignored in both directions
 *
 * - `wasp`: the WASP report of ATAK's WASP plugin
 * - `floodhub`: the forecast of a Flood Hub gauge, which etl-floodhub adds for the marker's tab in cloudtak-plugin-floodhub
 * - `avalanche`: the forecast of an avalanche region, which etl-avalanche adds for the marker's tab in cloudtak-plugin-avalanche
 * - `cap`: a CAP-NZ alert, which etl-capnz adds for the marker's tab in cloudtak-plugin-capnz
 */
export const EXTENSION_ELEMENTS: readonly string[] = ['wasp', 'floodhub', 'avalanche', 'cap'];

/**
 * Largest serialized size of one element, in characters. A larger one is skipped rather than truncated. A WASP structure
 * with 60 victims is about 30 KB, so this leaves room for several hundred
 */
export const EXTENSION_MAX_LENGTH = 128 * 1024;

/** Deepest nesting of one element. XML serialization recurses, so this bounds the work */
export const EXTENSION_MAX_DEPTH = 10;

/**
 * The live conversion replaces a CoT's type with a 2525 symbol (`normalize2525`), so by the time a
 * feature is sent back its type is `a-f-G` and the original is gone. A receiving plugin selects its
 * objects by CoT type, so for the elements below the type is rebuilt from the element itself.
 */
const COT_TYPES: Record<string, (element: Record<string, unknown>) => string | undefined> = {
    wasp: waspCotType,
};

const WASP_TYPES: Record<string, string> = {
    structure: 'a-f-G-wasp-struct',
    victim: 'a-f-G-wasp-vic',
    hazard: 'a-f-G-wasp-haz',
    vehicle: 'a-f-G-E-V-wasp-veh',
    shelter: 'a-f-G-wasp-shelter',
    helicopter: 'a-f-G-wasp-helicopter',
    flood: 'a-f-G-wasp-flood',
    extra: 'a-f-G-wasp-extra',
    targeted_search: 'a-f-G-wasp-targeted-search',
};

/** The CoT type of a `<wasp version="3">` element, named by the object it holds */
function waspCotType(wasp: Record<string, unknown>): string | undefined {
    for (const [name, type] of Object.entries(WASP_TYPES)) {
        if (isRecord(wasp[name])) return type;
    }

    // `other` objects carry their kind: a-f-G-wasp-other-<yamlCotType>
    const other = wasp.other;
    if (isRecord(other) && isRecord(other._attributes)) {
        const kind = other._attributes.yamlCotType;
        if (typeof kind === 'string' && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(kind)) return `a-f-G-wasp-other-${kind}`;
    }

    return undefined;
}

export type FeatureExtensions = Record<string, unknown>;

type CoTFeature = Awaited<ReturnType<typeof CoTParser.to_geojson>>;
type ToGeoJSONOptions = Parameters<typeof CoTParser.to_geojson>[1];
type FromGeoJSONInput = Parameters<typeof CoTParser.from_geojson>[0];
type MissionFeats = Awaited<ReturnType<TAKAPI['Mission']['latestFeats']>>;
type MissionOptions = Parameters<TAKAPI['Mission']['latestFeats']>[1];

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function depthWithin(value: unknown, remaining: number): boolean {
    if (remaining < 0) return false;
    if (Array.isArray(value)) return value.every((item) => depthWithin(item, remaining - 1));
    if (isRecord(value)) return Object.values(value).every((item) => depthWithin(item, remaining - 1));
    return true;
}

/** An element is carried only if it is a plain object of limited depth and serialized size */
function acceptable(name: string, value: unknown): value is Record<string, unknown> {
    if (!isRecord(value) || !depthWithin(value, EXTENSION_MAX_DEPTH)) return false;

    if (JSON.stringify(value).length > EXTENSION_MAX_LENGTH) {
        console.warn(`not ok - detail element '${name}' is larger than ${EXTENSION_MAX_LENGTH} characters and is not carried`);
        return false;
    }

    return true;
}

function pick(source: Record<string, unknown> | undefined): FeatureExtensions | undefined {
    if (!source) return undefined;

    const picked: FeatureExtensions = {};
    for (const name of EXTENSION_ELEMENTS) {
        if (source[name] !== undefined && acceptable(name, source[name])) picked[name] = source[name];
    }

    return Object.keys(picked).length ? picked : undefined;
}

/** The `yamlCotType` of a WASP `other` object, which says what it is */
function waspOtherType(extensions: FeatureExtensions | undefined): unknown {
    const wasp = extensions?.wasp;
    const other = isRecord(wasp) ? wasp.other : undefined;
    return isRecord(other) && isRecord(other._attributes) ? other._attributes.yamlCotType : undefined;
}

/** Longest custom role attribute written to CoT */
const CUSTOM_ROLE_MAX_LENGTH = 64;

/**
 * CoTParser.to_geojson, with the listed detail elements as `properties.extensions`
 *
 * A WASP `other` marker has no icon path, because ATAK's plugin draws it from icons of its own, so it is given the icon of
 * its type in the WASP iconset
 */
export async function cotToFeature(cot: CoT, opts?: ToGeoJSONOptions): Promise<CoTFeature> {
    const feat = await CoTParser.to_geojson(cot, { ...opts, extensions: [...EXTENSION_ELEMENTS] });
    const props = feat.properties as Record<string, unknown>;
    const extensions = pick(props.extensions as Record<string, unknown> | undefined);
    if (!extensions) {
        delete props.extensions;
        return feat;
    }
    props.extensions = extensions;
    const icon = props.icon ? undefined : waspOtherIcon(waspOtherType(extensions));
    if (icon) props.icon = icon;
    return feat;
}
/**
 * Write a custom role to `<__group>` under the names ATAK uses. node-cot (up to 14.72.0) knows ATAK's internal
 * `customRole` names instead and removes `exrole` and `abbr`, so they are put back after the conversion.
 * One which is empty or too long is left out
 */
function writeCustomRole(cot: CoT, role: Record<string, unknown>): CoT {
    const element = (cot.detail() as Record<string, unknown>).__group;
    if (!isRecord(element) || !isRecord(element._attributes)) return cot;
    for (const [key, value] of Object.entries(role)) {
        if (typeof value === 'string' && value && value.length <= CUSTOM_ROLE_MAX_LENGTH) {
            element._attributes[key] = value;
        }
    }
    return cot;
}

/**
 * CoTParser.from_geojson, with the listed elements of `properties.extensions` written back into the detail
 *
 * Anything else a client put in `extensions`, or an element past the limits, is left out before node-cot sees it, and
 * node-cot rejects a malformed one with a 400. The CoT type is rebuilt from the element where `COT_TYPES` knows how.
 *
 * A feature that carries extensions is converted as a copy, so the caller's feature is left as it was.
 */
export async function featureToCot(feat: FromGeoJSONInput): Promise<CoT> {
    const given = (feat as { properties?: Record<string, unknown> }).properties?.extensions;
    // Read before the conversion, which removes them from the caller's feature as well
    const group = (feat as { properties?: Record<string, unknown> }).properties?.group;
    const role = isRecord(group) ? { exrole: group.exrole, abbr: group.abbr } : {};
    if (given === undefined) return writeCustomRole(await CoTParser.from_geojson(feat), role);
    const copy = structuredClone(feat);
    const props = (copy as { properties: Record<string, unknown> }).properties;
    const extensions = pick(isRecord(given) ? props.extensions as Record<string, unknown> : undefined);
    if (extensions) props.extensions = extensions;
    else delete props.extensions;
    // The icon of an `other` marker came from cotToFeature. ATAK has none for it, so it is not sent
    if (extensions && props.icon !== undefined && props.icon === waspOtherIcon(waspOtherType(extensions))) {
        delete props.icon;
    }
    const cot = await CoTParser.from_geojson(copy);
    for (const [name, value] of Object.entries(extensions ?? {})) {
        const type = COT_TYPES[name]?.(value as Record<string, unknown>);
        if (type) cot.type(type);
    }
    return writeCustomRole(cot, role);
}
/**
 * The latest features of a Data Sync, with the listed detail elements kept
 *
 * The same as TAKAPI.Mission.latestFeats, except that it keeps only the listed elements, within their limits.
 */
export async function missionFeatures(api: TAKAPI, name: string, opts?: MissionOptions): Promise<MissionFeats> {
    const features: MissionFeats['features'] = [];
    const res = CoTParser.from_xml_document(await api.Mission.latestCots(name, opts));
    const invalid: MissionFeats['invalid'] = res.invalid.map((entry) => ({
        error: entry.error,
        feature: entry.event,
    }));

    for (const cot of res.cots) {
        try {
            features.push(await cotToFeature(cot));
        } catch (err) {
            invalid.push({
                error: err instanceof Error ? err.message : String(err),
                feature: cot.raw.event,
            });
        }
    }

    return { features, invalid };
}
