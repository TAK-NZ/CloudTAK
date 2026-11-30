#!/usr/bin/env node
/**
 * Convert a LINZ Basemaps style into a CloudTAK `styles` array (one vector tile source plus a flat list
 * of layers).
 *
 *   LINZ_API_KEY=<key> node scripts/migrate-linz-style.mjs <style> > out.json
 *   LINZ_API_KEY=<key> node scripts/migrate-linz-style.mjs topolite-v2 \
 *       > config/LINZ_Vector_Map_Styles/LINZ_Topolite_V2_Hillshade_CDN.migrated.json
 *
 * <style> is a name from https://basemaps.linz.govt.nz/v1/styles/<style>.json, for example
 * `topographic-v2` or `topolite-v2`. The key is read from the environment so that it never lands in a
 * file or a shell history line of its own. The styles are always requested for the WebMercatorQuad tile
 * matrix. LINZ also publishes NZTM2000Quad, but MapLibre draws Web Mercator tiles only.
 *
 * Changes made to the LINZ layers:
 *   - Only the layers of the `LINZ Basemaps` vector source and the background are kept. CloudTAK takes one
 *     tile source per basemap. The source name stays `LINZ Basemaps`; CloudTAK replaces it with the basemap id.
 *   - Raster hillshade layers (Topolite uses the pre-rendered `LINZ-Hillshade-Igor` tiles) and hillshade
 *     layers on LINZ's own DEM source are replaced by LINZ's `hillshade` layer from the Topographic V2
 *     style, on the `__terrain__` source. CloudTAK resolves that to the DEM assigned to the basemap and skips
 *     the layer when there is none.
 *   - Legacy filters are converted to expressions with scripts/migrate-maplibre-filters.js.
 *   - `icon-image`, `fill-pattern` and `line-pattern` names are prefixed with `linz-topographic:`, the id the
 *     LINZ sprite is registered under in app/src/stores/map.ts.
 *   - `Open Sans Medium`, which the server has no glyphs for, becomes `Open Sans Regular`.
 *   - The first layer after the background is tagged as the `ocean` overlay slot, position `below`: LINZ draws
 *     land on top of a sea-coloured background. See docs/OVERLAY-SLOTS.md.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const key = process.env.LINZ_API_KEY;
const [style] = process.argv.slice(2);
if (!key || !style) {
    console.error('Usage: LINZ_API_KEY=<key> node scripts/migrate-linz-style.mjs <style>   (for example topolite-v2)');
    process.exit(1);
}
const SOURCE_NAME = 'LINZ Basemaps';
const SPRITE_PREFIX = 'linz-topographic:';
const REFERENCE_STYLE = 'topographic-v2';
async function fetchStyle(name) {
    const url = `https://basemaps.linz.govt.nz/v1/styles/${name}.json?api=${encodeURIComponent(key)}&tileMatrix=WebMercatorQuad`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Style ${name}: HTTP ${res.status}`);
    return await res.json();
}
/** Prefix an image name, or every name in a zoom function. Anything else would silently lose its icons. */
function prefixImage(v, where) {
    if (typeof v === 'string') return v.startsWith(SPRITE_PREFIX) ? v : SPRITE_PREFIX + v;
    if (v && typeof v === 'object' && Array.isArray(v.stops)) {
        return { ...v, stops: v.stops.map(([zoom, name]) => [zoom, prefixImage(name, where)]) };
    }
    throw new Error(`Unsupported ${where} value: ${JSON.stringify(v)}`);
}
function migrateFilters(layers) {
    const dir = mkdtempSync(join(tmpdir(), 'linz-style-'));
    const file = join(dir, 'layers.json');
    writeFileSync(file, JSON.stringify(layers));
    const script = join(dirname(fileURLToPath(import.meta.url)), 'migrate-maplibre-filters.js');
    // Without --stdout it writes layers.migrated.json next to the input. Its stdout also carries a banner.
    const res = spawnSync('node', [script, file], { encoding: 'utf8' });
    if (res.status !== 0) throw new Error(`migrate-maplibre-filters.js failed: ${res.stderr}`);
    return JSON.parse(readFileSync(join(dir, 'layers.migrated.json'), 'utf8'));
}
const descriptor = await fetchStyle(style);
const reference = style === REFERENCE_STYLE ? descriptor : await fetchStyle(REFERENCE_STYLE);
const terrainHillshade = reference.layers.find((l) => l.type === 'hillshade');
if (!terrainHillshade) throw new Error(`${REFERENCE_STYLE} has no hillshade layer to copy`);
const dropped = { otherSource: 0, hillshade: 0 };
const kept = [];
for (const layer of descriptor.layers) {
    if (layer.type === 'background') {
        kept.push(layer);
    } else if (layer.type === 'hillshade' || (layer.type === 'raster' && /hillshade/i.test(layer.id))) {
        kept.push({ ...structuredClone(terrainHillshade), id: layer.id });
        dropped.hillshade++;
    } else if (layer.source === SOURCE_NAME) {
        kept.push(layer);
    } else {
        dropped.otherSource++;
    }
}
const out = migrateFilters(kept).map((layer) => {
    const l = structuredClone(layer);
    if (l.type === 'hillshade') l.source = '__terrain__';
    if (l.layout?.['icon-image'] !== undefined) l.layout['icon-image'] = prefixImage(l.layout['icon-image'], 'icon-image');
    for (const prop of ['fill-pattern', 'line-pattern']) {
        if (l.paint?.[prop] !== undefined) l.paint[prop] = prefixImage(l.paint[prop], prop);
    }
    if (Array.isArray(l.layout?.['text-font'])) {
        l.layout['text-font'] = l.layout['text-font'].map((font) => font === 'Open Sans Medium' ? 'Open Sans Regular' : font);
    }
    return l;
});
const first = out.find((l) => l.type !== 'background');
if (!first) throw new Error('No layer to tag as the ocean slot');
first.metadata = { ...first.metadata, 'cloudtak:slot': 'ocean', 'cloudtak:slot-position': 'below' };
const fonts = [...new Set(out.flatMap((l) => l.layout?.['text-font'] ?? []))].sort();
console.error(`${out.length} layers kept from ${descriptor.layers.length} (${descriptor.name}); dropped`, dropped);
console.error('fonts used:', fonts.join(', '));
console.log(JSON.stringify(out, null, 4));
