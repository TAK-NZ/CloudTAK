#!/usr/bin/env node
/**
 * Convert an Amazon Location Service style descriptor into a CloudTAK `styles`
 * array (one vector tile source plus a flat list of layers).
 *
 *   node scripts/migrate-aws-style.mjs [Style] [Color] [region] > out.json
 *   node scripts/migrate-aws-style.mjs Standard Light ap-southeast-2 \
 *       > config/AWS_Vector_Map_Styles/AWS_Standard_Light_CDN.migrated.json
 *
 * Changes made to the upstream layers:
 *   - `source` is set to SOURCE_NAME; CloudTAK replaces it with the basemap id.
 *   - `text-font` becomes `Open Sans Bold`, the only face CloudTAK declares
 *     (the style has no glyphs URL). AWS uses expressions for some fonts.
 *   - `icon-image` names are prefixed with `aws-<style>-<color>:`, the id the
 *     sprite is registered under in app/src/stores/map.ts. The prefix goes on
 *     each output of the expression, because a `zoom` step must stay at the
 *     top level of a layout property.
 *   - The `background` layer is dropped; CloudTAK paints its own.
 */
const [style = 'Standard', color = 'Light', region = 'ap-southeast-2'] = process.argv.slice(2);
const SOURCE_NAME = 'AWS Location Vector Basemap';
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

const url = `https://maps.geo.${region}.api.aws/v2/styles/${style}/descriptor?color-scheme=${color}`;
const res = await fetch(url);
if (!res.ok) throw new Error(`${url}: ${res.status}`);
const descriptor = await res.json();

const sources = Object.entries(descriptor.sources).filter(([, s]) => s.type === 'vector');
if (sources.length !== 1) throw new Error(`Expected one vector source, found ${sources.length}`);
const [vectorSource] = sources[0];

const out = [];
const dropped = { background: 0, otherSource: 0 };
let iconsPrefixed = 0;

for (const layer of descriptor.layers) {
    if (layer.type === 'background') { dropped.background++; continue; }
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

console.error(`${out.length} layers kept from ${descriptor.layers.length} (${descriptor.name})`);
console.error(`icon-image prefixed on ${iconsPrefixed} layers; dropped`, dropped);
console.log(JSON.stringify(out, null, 2));
