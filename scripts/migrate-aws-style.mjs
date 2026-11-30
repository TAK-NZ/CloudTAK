#!/usr/bin/env node
/**
 * Convert an Amazon Location Service style descriptor into a CloudTAK `styles`
 * array (one vector tile source plus a flat list of layers).
 *
 *   node scripts/migrate-aws-style.mjs [Style] [Color] [region] [--traffic All|Congestion] > out.json
 *   node scripts/migrate-aws-style.mjs Standard Light ap-southeast-2 \
 *       > config/AWS_Vector_Map_Styles/AWS_Standard_Light_CDN.migrated.json
 *
 * Styles and the tile source each file is meant for:
 *   Standard              vector.basemap  basemap (land, water, roads, labels)
 *   Monochrome            vector.basemap  basemap, shades of gray, for data overlays
 *   Hybrid                vector.basemap  overlay on a raster.satellite basemap
 *                                          (roads and labels only, no satellite layer)
 *   --traffic <mode>      vector.traffic  overlay; keeps only the traffic layers.
 *                                          Identical for Standard and Hybrid, so use Standard.
 *
 * Changes made to the upstream layers:
 *   - `source` is set to SOURCE_NAME; CloudTAK replaces it with the basemap id.
 *   - `text-font` becomes `Open Sans Bold`, the only face CloudTAK declares
 *     (the style has no glyphs URL). AWS uses expressions for some fonts.
 *   - `icon-image` names are prefixed with `aws-<style>-<color>:`, the id the
 *     sprite is registered under in app/src/stores/map.ts. The prefix goes on
 *     each output of the expression, because a `zoom` step must stay at the
 *     top level of a layout property.
 *   - The `background` layer is kept for Standard and Monochrome, where it is the
 *     land color (Standard Dark is hsl(180, 5%, 16%)). CloudTAK does not add it as a layer; it
 *     reads its `background-color` into the shared map background
 *     (mapStore.updateBackground). Without it a basemap draws on CloudTAK's
 *     default beige. Hybrid and traffic are overlays, so theirs is dropped.
 *   - Standard and Monochrome get a `hillshade` layer on the `__terrain__` source, which CloudTAK
 *     resolves to the raster-dem basemap assigned to the basemap (or the default terrain) and skips
 *     when there is none. It sits where AWS puts its own vector hillshade (before `admin_region`,
 *     under water, roads and labels). AWS's version needs `?additional-features=Hillshade` on the
 *     tile URL, fades out by z15.5 and does not use the DEM, so it is not copied.
 *   - Standard and Monochrome tag `water_ocean`, the last ocean fill, as the `ocean` overlay slot
 *     (`cloudtak:slot`). An overlay that asks for that slot, such as Seascape, is drawn directly above
 *     it, under the piers, buildings, roads and labels. See docs/OVERLAY-SLOTS.md.
 */
const args = process.argv.slice(2);
const flag = args.indexOf('--traffic');
const traffic = flag === -1 ? null : args.splice(flag, 2)[1];
if (flag !== -1 && !['All', 'Congestion'].includes(traffic)) throw new Error('--traffic must be All or Congestion');
const [style = 'Standard', color = 'Light', region = 'ap-southeast-2'] = args;
const SOURCE_NAME = traffic ? 'AWS Location Vector Traffic' : 'AWS Location Vector Basemap';
const FONT = ['Open Sans Bold'];
const SPRITE_PREFIX = `aws-${style.toLowerCase()}-${color.toLowerCase()}:`;

/** Prefix every image name an `icon-image` value can produce */
function prefixImage(v) {
    if (typeof v === 'string') return SPRITE_PREFIX + v;
    if (!Array.isArray(v)) return v;
    const [op, ...args] = v;
    switch (op) {
        case 'case': // [cond, out, cond, out, ..., default]
            return [op, ...args.map((a, i) => (i % 2 === 1 || i === args.length - 1) ? prefixImage(a) : a)];
        case 'match': // [input, label, out, label, out, ..., default]
            return [op, args[0], ...args.slice(1).map((a, i) => (i % 2 === 1 || i === args.length - 2) ? prefixImage(a) : a)];
        case 'step': // [input, out0, stop, out, stop, out, ...]
            return [op, args[0], ...args.slice(1).map((a, i) => i % 2 === 0 ? prefixImage(a) : a)];
        case 'concat':
            return [op, SPRITE_PREFIX, ...args];
        default:
            return ['concat', SPRITE_PREFIX, v];
    }
}

const url = `https://maps.geo.${region}.api.aws/v2/styles/${style}/descriptor?color-scheme=${color}`
    + (traffic ? `&traffic=${traffic}` : '');
const res = await fetch(url);
if (!res.ok) throw new Error(`${url}: ${res.status}`);
const descriptor = await res.json();

// With --traffic the descriptor has two vector sources (`aws` and `traffic`); keep the one wanted
const sources = Object.entries(descriptor.sources)
    .filter(([name, s]) => s.type === 'vector' && (name === 'traffic') === !!traffic);
if (sources.length !== 1) throw new Error(`Expected one vector source, found ${sources.length}`);
const [vectorSource] = sources[0];

const out = [];
const keepBackground = (style === 'Standard' || style === 'Monochrome') && !traffic;
const dropped = { background: 0, otherSource: 0 };
let iconsPrefixed = 0;

for (const layer of descriptor.layers) {
    if (layer.type === 'background') {
        if (keepBackground) out.push(structuredClone(layer));
        else dropped.background++;
        continue;
    }
    if (layer.source !== vectorSource) { dropped.otherSource++; continue; }

    const l = structuredClone(layer);
    l.source = SOURCE_NAME;

    if (l.type === 'symbol' && l.layout) {
        if (l.layout['text-font'] !== undefined) l.layout['text-font'] = FONT;
        if (l.layout['icon-image'] !== undefined) {
            l.layout['icon-image'] = prefixImage(l.layout['icon-image']);
            iconsPrefixed++;
        }
    }
    out.push(l);
}

if (keepBackground) {
    const dark = color === 'Dark';
    const hillshade = {
        id: 'hillshade',
        type: 'hillshade',
        source: '__terrain__',
        paint: {
            'hillshade-exaggeration': 0.5,
            'hillshade-illumination-anchor': 'map',
            'hillshade-illumination-direction': 315,
            'hillshade-shadow-color': dark ? 'rgba(0, 0, 0, 0.5)' : 'rgba(0, 0, 0, 0.35)',
            'hillshade-highlight-color': dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.25)',
            'hillshade-accent-color': dark ? 'rgba(0, 0, 0, 0.2)' : 'rgba(0, 0, 0, 0.15)'
        }
    };
    const ocean = out.find((l) => l.id === 'water_ocean');
    if (!ocean) throw new Error('No water_ocean layer to tag as the ocean slot');
    ocean.metadata = { ...ocean.metadata, 'cloudtak:slot': 'ocean', 'cloudtak:slot-position': 'above' };
    const at = out.findIndex((l) => l.id === 'admin_region');
    if (at === -1) throw new Error('No admin_region layer to place the hillshade before');
    out.splice(at, 0, hillshade);
}
console.error(`${out.length} layers kept from ${descriptor.layers.length} (${descriptor.name})`);
console.error(`icon-image prefixed on ${iconsPrefixed} layers; dropped`, dropped);
console.log(JSON.stringify(out, null, 2));
