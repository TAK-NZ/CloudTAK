import test from 'node:test';
import assert from 'node:assert';
import { Ajv } from 'ajv';
import { CoTParser } from '@tak-ps/node-cot';
import type { TAKAPI } from '@tak-ps/node-tak';
import {
    cotToFeature,
    featureToCot,
    missionFeatures,
    EXTENSION_MAX_LENGTH,
    EXTENSION_MAX_DEPTH,
} from '../common/detail-extensions.js';
import { FeatureWithExtensions, InputFeatureWithExtensions } from '../common/types.js';

// Shaped like a WASP 5.8.0.1 structure report (values are placeholders)
const WASP = `<event version="2.0" uid="00000000-0000-4000-8000-000000000001" type="a-f-G-wasp-struct" how="h-e" time="2026-12-09T20:00:00.000Z" start="2026-12-09T20:00:00.000Z" stale="2026-12-10T20:00:00.000Z"><point lat="-41.29" lon="174.78" hae="0" ce="9999999" le="9999999"/><detail><contact callsign="HDS.FRD.001"/><wasp version="3"><structure damageLevel="HEAVY" type="RESIDENTIAL_MULTI" confirmedVictimCount="2" notes="" createdOffline="true"><victims><victim victimState="CONFIRMED"/><victim victimState="POTENTIAL"/></victims></structure></wasp><usericon iconsetpath="771ba1a6-e1b6-475a-ba75-fea523d96e23/WASP Icons/structure_heavy_damage.png"/></detail></event>`;

const PLAIN = `<event version="2.0" uid="00000000-0000-4000-8000-000000000002" type="a-f-G-U-C" how="m-g" time="2026-12-09T20:00:00.000Z" start="2026-12-09T20:00:00.000Z" stale="2026-12-09T20:10:00.000Z"><point lat="-41.29" lon="174.78" hae="0" ce="9999999" le="9999999"/><detail><contact callsign="PLAIN"/></detail></event>`;

// batch-schema validates every request and response with these options
const ajv = new Ajv({ strict: false, allErrors: true, useDefaults: true, removeAdditional: 'all', coerceTypes: true });

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const props = (feat: { properties: unknown }) => feat.properties as Obj;
const detail = (cot: { raw: { event: { detail?: unknown } } }) => cot.raw.event.detail as Obj;
const wasp = (feat: { properties: unknown }) => (props(feat).extensions as Obj | undefined)?.wasp;

test('cotToFeature - keeps the wasp detail as properties.extensions', async () => {
    const feat = await cotToFeature(CoTParser.from_xml(WASP));

    assert.equal(wasp(feat)._attributes.version, '3');
    assert.equal(wasp(feat).structure._attributes.damageLevel, 'HEAVY');
    assert.equal(wasp(feat).structure.victims.victim.length, 2);
});

test('cotToFeature - a CoT without listed elements has no extensions', async () => {
    const feat = await cotToFeature(CoTParser.from_xml(PLAIN));

    assert.equal(props(feat).extensions, undefined);
});

test('cotToFeature - elements that are not listed are not carried', async () => {
    const cot = CoTParser.from_xml(PLAIN);
    detail(cot).other = { _attributes: { a: '1' } };
    const feat = await cotToFeature(cot);

    assert.equal(props(feat).extensions, undefined);
});

test('cotToFeature - an element over the size or depth limit is skipped', async () => {
    const big = CoTParser.from_xml(WASP);
    detail(big).wasp.structure._attributes.notes = 'x'.repeat(EXTENSION_MAX_LENGTH);
    assert.equal(props(await cotToFeature(big)).extensions, undefined);

    const deep = CoTParser.from_xml(WASP);
    let node: Record<string, unknown> = {};
    detail(deep).wasp = node;
    for (let i = 0; i <= EXTENSION_MAX_DEPTH; i++) node = (node.child = {}) as Record<string, unknown>;
    assert.equal(props(await cotToFeature(deep)).extensions, undefined);
});

test('featureToCot - writes the detail back after a JSON round trip', async () => {
    const original = CoTParser.from_xml(WASP);
    const wire = JSON.parse(JSON.stringify(await cotToFeature(original)));

    const cot = await featureToCot(wire);
    const xml = CoTParser.to_xml(cot);

    assert.match(xml, /<wasp version="3">/);
    assert.deepEqual(detail(cot).wasp, detail(original).wasp);
    assert.deepEqual(detail(CoTParser.from_xml(xml)).wasp, detail(original).wasp);
});

test('featureToCot - without it node-cot drops the detail', async () => {
    const wire = JSON.parse(JSON.stringify(await cotToFeature(CoTParser.from_xml(WASP))));
    const cot = await CoTParser.from_geojson(wire);

    assert.equal(detail(cot).wasp, undefined);
});

test('featureToCot - only listed elements are written, and never over one node-cot built', async () => {
    const wire = JSON.parse(JSON.stringify(await cotToFeature(CoTParser.from_xml(WASP))));
    wire.properties.extensions.contact = { _attributes: { callsign: 'SPOOFED' } };
    wire.properties.extensions.link = { _attributes: { uid: 'x' } };
    wire.properties.extensions.wasp = { _attributes: { version: '3' }, ...wire.properties.extensions.wasp };

    const cot = await featureToCot(wire);

    assert.equal(detail(cot).contact._attributes.callsign, 'HDS.FRD.001');
    assert.notEqual(detail(cot).link?._attributes?.uid, 'x');
    assert.ok(detail(cot).wasp);
});

test('featureToCot - rejects an oversized or non-object element', async () => {
    const wire = JSON.parse(JSON.stringify(await cotToFeature(CoTParser.from_xml(WASP))));
    wire.properties.extensions.wasp = 'not an object';
    assert.equal(detail(await featureToCot(structuredClone(wire))).wasp, undefined);

    wire.properties.extensions.wasp = { _attributes: { notes: 'x'.repeat(EXTENSION_MAX_LENGTH) } };
    assert.equal(detail(await featureToCot(wire)).wasp, undefined);
});

test('missionFeatures - matches TAKAPI.Mission.latestFeats and adds the detail', async () => {
    const doc = `<events>${WASP}${PLAIN}</events>`;
    const api = { Mission: { latestCots: async () => doc } } as unknown as TAKAPI;

    const res = await missionFeatures(api, 'guid');
    assert.equal(res.invalid.length, 0);
    assert.equal(res.features.length, 2);
    assert.ok(wasp(res.features[0]));
    assert.equal(props(res.features[1]).extensions, undefined);

    // Without the detail, the features are what node-tak returns
    const { default: Mission } = await import('@tak-ps/node-tak/lib/api/mission');
    const stock = await Mission.prototype.latestFeats.call({ latestCots: async () => doc }, 'guid');
    for (const feat of res.features) delete props(feat).extensions;
    assert.deepEqual(res.features, stock.features);
});

test('schemas - extensions survive the API validation that strips unknown properties', async () => {
    const feat = JSON.parse(JSON.stringify(await cotToFeature(CoTParser.from_xml(WASP))));

    const response = ajv.compile(FeatureWithExtensions);
    const kept = structuredClone(feat);
    assert.ok(response(kept), JSON.stringify(response.errors));
    assert.deepEqual(kept.properties.extensions, feat.properties.extensions);

    const input = ajv.compile(InputFeatureWithExtensions);
    const submitted = structuredClone(feat);
    assert.ok(input(submitted), JSON.stringify(input.errors));
    assert.deepEqual(submitted.properties.extensions, feat.properties.extensions);

    // Control: a schema without the key removes it, which is why the routes need the extended one
    const { Feature } = await import('@tak-ps/node-cot');
    const stripped = structuredClone(feat);
    ajv.compile(Feature.Feature)(stripped);
    assert.equal(stripped.properties.extensions, undefined);
});
