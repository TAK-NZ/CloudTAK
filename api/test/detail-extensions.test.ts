import test from 'node:test';
import assert from 'node:assert';
import { Ajv } from 'ajv';
import { CoTParser, Feature } from '@tak-ps/node-cot';
import type { TAKAPI } from '@tak-ps/node-tak';
import {
    cotToFeature,
    featureToCot,
    missionFeatures,
    EXTENSION_MAX_LENGTH,
    EXTENSION_MAX_DEPTH,
} from '../common/detail-extensions.js';
import { WASP_OTHER_ICONS, WASP_ICONSET, waspOtherIcon } from '../common/wasp-icons.js';

// Shaped like a WASP 5.8.0.1 structure report (values are placeholders)
const WASP = `<event version="2.0" uid="00000000-0000-4000-8000-000000000001" type="a-f-G-wasp-struct" how="h-e" time="2026-12-09T20:00:00.000Z" start="2026-12-09T20:00:00.000Z" stale="2026-12-10T20:00:00.000Z"><point lat="-41.29" lon="174.78" hae="0" ce="9999999" le="9999999"/><detail><contact callsign="HDS.FRD.001"/><wasp version="3"><structure damageLevel="HEAVY" type="RESIDENTIAL_MULTI" confirmedVictimCount="2" notes="" createdOffline="true"><victims><victim victimState="CONFIRMED"/><victim victimState="POTENTIAL"/></victims></structure></wasp><usericon iconsetpath="771ba1a6-e1b6-475a-ba75-fea523d96e23/WASP Icons/structure_heavy_damage.png"/></detail></event>`;

// A WASP `other` marker as ATAK sends it: no usericon, the plugin draws its own icon
const OTHER = `<event version="2.0" uid="00000000-0000-4000-8000-000000000003" type="a-f-G-wasp-other-confirmed-bomb" how="h-e" time="2026-12-09T20:00:00.000Z" start="2026-12-09T20:00:00.000Z" stale="2026-12-10T20:00:00.000Z"><point lat="-41.29" lon="174.78" hae="0" ce="9999999" le="9999999"/><detail><contact callsign="CB.FRD.001"/><wasp version="3"><other yamlCotType="confirmed-bomb" subtype="null" notes="" hazards=""/></wasp></detail></event>`;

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

test('featureToCot - node-cot writes any element it is given, so the allow-list is applied before it', async () => {
    const wire = JSON.parse(JSON.stringify(await cotToFeature(CoTParser.from_xml(WASP))));
    wire.properties.extensions.mystery = { _attributes: { a: '1' } };

    assert.ok(detail(await CoTParser.from_geojson(structuredClone(wire))).mystery);
    assert.equal(detail(await featureToCot(wire)).mystery, undefined);
});

test('featureToCot - a malformed element is rejected by node-cot with a 400', async () => {
    const wire = JSON.parse(JSON.stringify(await cotToFeature(CoTParser.from_xml(WASP))));
    wire.properties.extensions.wasp = { _attributes: { 'bad name': '1' } };

    await assert.rejects(featureToCot(wire), (err: { status?: number }) => err.status === 400);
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

// As the live path delivers a WASP marker: the CoT type is replaced by a 2525 symbol (seen on Test)
async function symbolFeature() {
    const wire = JSON.parse(JSON.stringify(await cotToFeature(CoTParser.from_xml(WASP))));
    wire.properties.type = '10031000000000000000';
    wire.properties.milicon = { id: '10031000000000000000' };
    return wire;
}

test('featureToCot - a feature typed with a 2525 number gets its CoT type back from the element', async () => {
    const wire = await symbolFeature();
    assert.equal((await CoTParser.from_geojson(structuredClone(wire))).type(), 'a-f-G', 'node-cot alone loses the type');

    const cot = await featureToCot(wire);

    assert.equal(cot.type(), 'a-f-G-wasp-struct');
    assert.match(CoTParser.to_xml(cot), /type="a-f-G-wasp-struct"/);
});

test('featureToCot - each WASP object gets the type ATAK selects it by', async () => {
    const expected: Record<string, string> = {
        structure: 'a-f-G-wasp-struct', victim: 'a-f-G-wasp-vic', hazard: 'a-f-G-wasp-haz', vehicle: 'a-f-G-E-V-wasp-veh',
        shelter: 'a-f-G-wasp-shelter', helicopter: 'a-f-G-wasp-helicopter', flood: 'a-f-G-wasp-flood', extra: 'a-f-G-wasp-extra',
        targeted_search: 'a-f-G-wasp-targeted-search',
    };

    for (const [element, type] of Object.entries(expected)) {
        const wire = await symbolFeature();
        wire.properties.extensions.wasp = { _attributes: { version: '3' }, [element]: { _attributes: {} } };
        assert.equal((await featureToCot(wire)).type(), type, element);
    }

    const other = await symbolFeature();
    other.properties.extensions.wasp = { _attributes: { version: '3' }, other: { _attributes: { yamlCotType: 'confirmed-weapon' } } };
    assert.equal((await featureToCot(other)).type(), 'a-f-G-wasp-other-confirmed-weapon');
});

test('featureToCot - the type is left alone when the element does not say what it is', async () => {
    const make = async (wasp: unknown) => {
        const wire = await symbolFeature();
        wire.properties.extensions.wasp = wasp;
        return featureToCot(wire);
    };

    const unknown = await make({ _attributes: { version: '3' }, mystery: { _attributes: {} } });
    assert.equal(unknown.type(), 'a-f-G');

    // a yamlCotType that could change the type into something else is not used
    for (const kind of ['', 'A-B', '../x', 'a b', 'a-', '-a', 'a--b']) {
        const cot = await make({ _attributes: { version: '3' }, other: { _attributes: { yamlCotType: kind } } });
        assert.equal(cot.type(), 'a-f-G', JSON.stringify(kind));
    }
});

test('featureToCot - rejects an oversized or non-object element', async () => {
    const wire = JSON.parse(JSON.stringify(await cotToFeature(CoTParser.from_xml(WASP))));
    wire.properties.extensions.wasp = 'not an object';
    assert.equal(detail(await featureToCot(structuredClone(wire))).wasp, undefined);

    wire.properties.extensions.wasp = { _attributes: { notes: 'x'.repeat(EXTENSION_MAX_LENGTH) } };
    assert.equal(detail(await featureToCot(wire)).wasp, undefined);
});

test('a structure with many victims is carried and sent back whole', async () => {
    const wire = JSON.parse(JSON.stringify(await cotToFeature(CoTParser.from_xml(WASP))));
    const victims = Array.from({ length: 80 }, (_, i) => ({ _attributes: { victimState: 'CONFIRMED', callsign: `CV.FRD.${i}`, notes: 'x'.repeat(200) } }));
    wire.properties.extensions.wasp.structure.victims = { victim: victims };
    assert.ok(JSON.stringify(wire.properties.extensions.wasp).length > 16 * 1024);
    const cot = await featureToCot(wire);
    assert.equal(detail(cot).wasp.structure.victims.victim.length, 80);
    const xml = `<events>${CoTParser.to_xml(cot)}</events>`;
    const back = await cotToFeature(CoTParser.from_xml(CoTParser.to_xml(cot)));
    assert.equal(wasp(back).structure.victims.victim.length, 80);
    assert.ok(xml.includes('CV.FRD.79'));
});
// What etl-floodhub submits for a gauge: the forecast of the gauge as one element (values are placeholders)
function floodhubFeature() {
    return {
        id: 'floodhub-subhybas_0000000000',
        type: 'Feature',
        properties: {
            callsign: 'Flood Gauge - SEVERE (FALL) [High confidence]',
            type: '13034000001702020000',
            time: '2026-12-09T20:00:00.000Z',
            start: '2026-12-09T20:00:00.000Z',
            stale: '2026-12-10T20:00:00.000Z',
            extensions: {
                floodhub: {
                    _attributes: {
                        version: '1', gaugeId: 'subhybas_0000000000', source: 'HYBAS', qualityVerified: true, severity: 'SEVERE',
                        googleSeverity: 'SEVERE', trend: 'FALL', unit: 'm³/s', issued: '2026-12-09T01:33:36.082Z', inundationMap: false,
                    },
                    thresholds: { _attributes: { aboveNormal: 1650.4, severe: 2123.9, extreme: 2791.5 } },
                    period: [
                        { _attributes: { start: '2026-12-08T00:00:00Z', end: '2026-12-09T00:00:00Z', value: 1775, severity: 'ABOVE_NORMAL', lead: 0, confidence: 'High' } },
                        { _attributes: { start: '2026-12-09T00:00:00Z', end: '2026-12-10T00:00:00Z', value: 2170.2, severity: 'SEVERE', lead: 0, confidence: 'High' } },
                        { _attributes: { start: '2026-12-10T00:00:00Z', end: '2026-12-11T00:00:00Z', value: 1518.3, lead: 1, confidence: 'Medium' } },
                    ],
                },
            },
        },
        geometry: { type: 'Point', coordinates: [169.635417, -46.16875] },
    };
}
test('floodhub - the forecast element is written to the CoT and read back from it', async () => {
    const cot = await featureToCot(floodhubFeature() as never);
    const element = detail(cot).floodhub;
    assert.equal(element._attributes.gaugeId, 'subhybas_0000000000');
    assert.equal(element.period.length, 3);
    assert.match(CoTParser.to_xml(cot), /<floodhub version="1" gaugeId="subhybas_0000000000"/);
    const back = await cotToFeature(CoTParser.from_xml(CoTParser.to_xml(cot)));
    const floodhub = (props(back).extensions as Obj).floodhub;
    assert.equal(floodhub._attributes.severity, 'SEVERE');
    assert.equal(floodhub.thresholds._attributes.severe, '2123.9');
    assert.equal(floodhub.period.length, 3);
    assert.equal(floodhub.period[2]._attributes.confidence, 'Medium');
});
test('floodhub - a gauge with one forecast period comes back as an object, not a list', async () => {
    const feat = floodhubFeature();
    feat.properties.extensions.floodhub.period = [feat.properties.extensions.floodhub.period[0]];
    const back = await cotToFeature(CoTParser.from_xml(CoTParser.to_xml(await featureToCot(feat as never))));
    const period = (props(back).extensions as Obj).floodhub.period;
    assert.equal(Array.isArray(period), false);
    assert.equal(period._attributes.value, '1775');
});
test('floodhub - the gauge marker keeps what it has without the element', async () => {
    const feat = floodhubFeature() as { properties: Obj };
    const cot = await featureToCot(feat as never);
    assert.equal(detail(cot).contact._attributes.callsign, 'Flood Gauge - SEVERE (FALL) [High confidence]');
    assert.equal(detail(cot).wasp, undefined);
});
// What etl-avalanche submits for a region: text as well as attributes, so special characters and line breaks are tried (values are placeholders)
function avalancheFeature() {
    return {
        id: 'avalanche-7-center',
        type: 'Feature',
        properties: {
            callsign: 'Avalanche Risk: Aoraki/Mt Cook - High (4)',
            type: 'a-f-X-i-g-a',
            time: '2026-12-09T20:00:00.000Z',
            start: '2026-12-09T20:00:00.000Z',
            stale: '2026-12-10T20:00:00.000Z',
            extensions: {
                avalanche: {
                    _attributes: { version: '1', regionId: 7, region: 'Aoraki/Mt Cook', level: 4, issued: '2026-12-11T05:16:36.000Z', expired: false, validHours: 48, confidence: 'Low' },
                    summary: { _text: 'Heavy snow & wind: "storm" slab <hazard>.\nNot a time for travel.' },
                    band: [
                        { _attributes: { name: 'High Alpine', rating: 4, min: 2000, description: 'Very dangerous avalanche conditions.' } },
                        { _attributes: { name: 'Alpine', rating: 3, min: 1500, max: 2000, description: 'Dangerous avalanche conditions.' } },
                        { _attributes: { name: 'Sub Alpine', rating: -2, max: 1500 } },
                    ],
                    problem: [
                        { _attributes: { priority: 'Primary', character: 'Storm Slab', trend: 'Increasing', likelihood: 4, size: 2, allDay: true, aspectsAlpine: 'n,ne,e,se,s' }, _text: '200cm of new snow.\n\nExpect storm shears.' },
                        { _attributes: { priority: 'Secondary', character: 'Loose Wet', likelihood: 3, size: 2, allDay: false, start: '11:00', end: '16:00' } },
                    ],
                    reason: [{ _text: 'We are uncertain due to a limited number of field observations.' }, { _text: 'Second reason, with a tāngata macron.' }],
                    info: [{ _attributes: { title: 'Mountain Weather' }, _text: 'Westerly gale 70 km/h.' }],
                },
            },
        },
        geometry: { type: 'Point', coordinates: [170.13, -43.59] },
    };
}
test('avalanche - the forecast element, with its text, is written to the CoT and read back from it', async () => {
    const cot = await featureToCot(avalancheFeature() as never);
    const xml = CoTParser.to_xml(cot);
    assert.match(xml, /<avalanche version="1" regionId="7"/);
    const back = await cotToFeature(CoTParser.from_xml(xml));
    const avalanche = (props(back).extensions as Obj).avalanche;
    assert.equal(avalanche._attributes.level, '4');
    assert.equal(avalanche._attributes.expired, false);
    assert.equal(avalanche.summary._text, 'Heavy snow & wind: "storm" slab <hazard>.\nNot a time for travel.');
    assert.equal(avalanche.band.length, 3);
    assert.equal(avalanche.band[2]._attributes.max, '1500');
    assert.equal(avalanche.problem.length, 2);
    assert.equal(avalanche.problem[0]._text, '200cm of new snow.\n\nExpect storm shears.');
    assert.equal(avalanche.problem[0]._attributes.allDay, true);
    assert.equal(avalanche.problem[1]._text, undefined);
    assert.equal(avalanche.reason.length, 2);
    assert.equal(avalanche.reason[1]._text, 'Second reason, with a tāngata macron.');
    // A single section is an object and not a list, as with any detail element
    assert.equal(Array.isArray(avalanche.info), false);
    assert.equal(avalanche.info._text, 'Westerly gale 70 km/h.');
});
test('avalanche - a region at the largest text the ETL sends is carried', async () => {
    const feat = avalancheFeature();
    const el = feat.properties.extensions.avalanche;
    el.info = Array.from({ length: 4 }, (_, i) => ({ _attributes: { title: `Section ${i}` }, _text: 'x'.repeat(4000) }));
    el.problem[0]._text = 'y'.repeat(4000);
    const cot = await featureToCot(feat as never);
    assert.equal(detail(cot).avalanche.info.length, 4);
    assert.ok(JSON.stringify(el).length < EXTENSION_MAX_LENGTH);
});
// What etl-capnz submits for an alert: several `info` blocks (one for each language), texts with line breaks and every kind of
// character, and the names of areas and not their polygons (values are placeholders)
function capFeature() {
    return {
        id: 'synthetic.1-center',
        type: 'Feature',
        properties: {
            callsign: 'Flooding expected',
            type: 'a-f-X-i',
            time: '2026-12-09T20:00:00.000Z',
            start: '2026-12-09T20:00:00.000Z',
            stale: '2026-12-10T20:00:00.000Z',
            extensions: {
                cap: {
                    _attributes: { version: '1', identifier: 'synthetic.1', sender: 'alerts@example.invalid', msgType: 'Update', status: 'Actual', sent: '2026-12-09T19:00:00.000Z', highPriority: false, signature: 'valid', certificateExpires: '2026-10-20T22:45:56.000Z', rights: 'Licensed under CC BY 4.0' },
                    reference: [{ _attributes: { sender: 'alerts@example.invalid', identifier: 'synthetic.0', sent: '2026-12-09T09:00:00.000Z' } }],
                    info: [
                        {
                            _attributes: { language: 'en-NZ', category: 'Met,Safety', event: 'Flood', urgency: 'Expected', severity: 'Severe', certainty: 'Likely', colour: '#FF181E', onset: '2026-12-09T21:00:00.000Z', expires: '2026-12-10T20:00:00.000Z' },
                            headline: { _text: 'Flooding expected: "rivers" <rise> & roads close' },
                            description: { _text: 'Rivers will rise.\n\nThe road to the coast may be cut. 80-110 mm & more.' },
                            instruction: { _text: 'Action: move to higher ground.' },
                            area: [{ _attributes: { description: 'Northern valley; Southern coast', polygons: 2, circles: 0 } }, { _attributes: { description: 'Coast', polygons: 1, circles: 0 } }],
                        },
                        {
                            _attributes: { language: 'mi-NZ', event: 'Waipuke', urgency: 'Expected', severity: 'Severe', certainty: 'Likely' },
                            headline: { _text: 'Te waipuke e tūmanakohia ana' },
                            description: { _text: 'Ka piki ngā awa.' },
                        },
                    ],
                },
            },
        },
        geometry: { type: 'Point', coordinates: [174.5, -39.5] },
    };
}
test('cap - an alert with several info blocks, with its text, is written to the CoT and read back from it', async () => {
    const cot = await featureToCot(capFeature() as never);
    const xml = CoTParser.to_xml(cot);
    assert.match(xml, /<cap version="1" identifier="synthetic.1"/);
    const back = await cotToFeature(CoTParser.from_xml(xml));
    const cap = (props(back).extensions as Obj).cap;
    assert.equal(cap._attributes.signature, 'valid');
    assert.equal(cap._attributes.certificateExpires, '2026-10-20T22:45:56.000Z');
    assert.equal(cap._attributes.highPriority, false);
    assert.equal(cap.reference._attributes.identifier, 'synthetic.0', 'a single reference is an object, not a list');
    assert.equal(cap.info.length, 2);
    assert.equal(cap.info[0].headline._text, 'Flooding expected: "rivers" <rise> & roads close');
    assert.equal(cap.info[0].description._text, 'Rivers will rise.\n\nThe road to the coast may be cut. 80-110 mm & more.');
    assert.equal(cap.info[0].area.length, 2);
    assert.equal(cap.info[0].area[0]._attributes.description, 'Northern valley; Southern coast');
    assert.equal(cap.info[0].area[0]._attributes.polygons, '2');
    assert.equal(cap.info[1]._attributes.language, 'mi-NZ');
    assert.equal(cap.info[1].headline._text, 'Te waipuke e tūmanakohia ana');
    assert.equal(cap.info[1].instruction, undefined);
});
test('cap - an alert with one info block comes back as an object, not a list', async () => {
    const feat = capFeature();
    feat.properties.extensions.cap.info = [feat.properties.extensions.cap.info[0]];
    delete (feat.properties.extensions.cap as { reference?: unknown }).reference;
    const back = await cotToFeature(CoTParser.from_xml(CoTParser.to_xml(await featureToCot(feat as never))));
    const cap = (props(back).extensions as Obj).cap;
    assert.equal(Array.isArray(cap.info), false);
    assert.equal(cap.info._attributes.language, 'en-NZ');
    assert.equal(cap.reference, undefined);
});
test('cap - the longest text the ETL sends, in several info blocks, is carried', async () => {
    const feat = capFeature();
    const el = feat.properties.extensions.cap;
    el.info = Array.from({ length: 3 }, (_, i) => ({ _attributes: { language: `l${i}`, event: 'x' }, description: { _text: 'x'.repeat(20000) }, instruction: { _text: 'y'.repeat(20000) } })) as never;
    assert.ok(JSON.stringify(el).length < EXTENSION_MAX_LENGTH, `${JSON.stringify(el).length} characters`);
    assert.equal(detail(await featureToCot(feat as never)).cap.info.length, 3);
});
test('missionFeatures - matches TAKAPI.Mission.latestFeats and adds the detail', async () => {
    const doc = `<events>${WASP}${PLAIN}</events>`;
    const api = { Mission: { latestCots: async () => doc } } as unknown as TAKAPI;

    const res = await missionFeatures(api, 'guid');
    assert.equal(res.invalid.length, 0);
    assert.equal(res.features.length, 2);
    assert.ok(wasp(res.features[0]));
    assert.equal(props(res.features[1]).extensions, undefined);

    // Without the detail, the features are what node-tak returns (which keeps every element, unfiltered)
    const { default: Mission } = await import('@tak-ps/node-tak/lib/api/mission');
    const stock = await Mission.prototype.latestFeats.call({ latestCots: async () => doc }, 'guid');
    for (const feat of [...res.features, ...stock.features]) delete props(feat).extensions;
    assert.deepEqual(res.features, stock.features);
});

test('schemas - extensions survive the API validation that strips unknown properties', async () => {
    const feat = JSON.parse(JSON.stringify(await cotToFeature(CoTParser.from_xml(WASP))));

    const response = ajv.compile(Feature.Feature);
    const kept = structuredClone(feat);
    assert.ok(response(kept), JSON.stringify(response.errors));
    assert.deepEqual(kept.properties.extensions, feat.properties.extensions);

    const input = ajv.compile(Feature.InputFeature);
    const submitted = structuredClone(feat);
    assert.ok(input(submitted), JSON.stringify(input.errors));
    assert.deepEqual(submitted.properties.extensions, feat.properties.extensions);
});

test('cotToFeature - an other marker with no icon path gets the icon of its type', async () => {
    const feat = await cotToFeature(CoTParser.from_xml(OTHER));

    assert.equal(props(feat).icon, `${WASP_ICONSET}:Bombs/bomb confirmed`);
});

test('cotToFeature - an icon the marker already has is kept, and other objects get none of the other icons', async () => {
    const withIcon = CoTParser.from_xml(OTHER);
    detail(withIcon).usericon = { _attributes: { iconsetpath: 'uid/set/own.png' } };
    const own = props(await CoTParser.to_geojson(withIcon)).icon;
    assert.ok(own);
    assert.equal(props(await cotToFeature(withIcon)).icon, own);

    const structure = CoTParser.from_xml(WASP);
    assert.equal(props(await cotToFeature(structure)).icon, props(await CoTParser.to_geojson(structure)).icon);
});

test('cotToFeature - an other marker of an unknown type gets no icon', async () => {
    const cot = CoTParser.from_xml(OTHER);
    detail(cot).wasp.other._attributes.yamlCotType = 'not-a-type';
    assert.equal(props(await cotToFeature(cot)).icon, undefined);

    detail(cot).wasp.other._attributes.yamlCotType = '__proto__';
    assert.equal(props(await cotToFeature(cot)).icon, undefined);
});

test('featureToCot - the icon given to an other marker is not sent back, one a user chose is', async () => {
    const feat = JSON.parse(JSON.stringify(await cotToFeature(CoTParser.from_xml(OTHER))));
    assert.ok(props(feat).icon);
    assert.equal(detail(await featureToCot(structuredClone(feat))).usericon, undefined);

    props(feat).icon = `${WASP_ICONSET}:Geo-Ops/Aerial Ignition`;
    assert.ok(detail(await featureToCot(structuredClone(feat))).usericon, 'a different icon stays');
});

test('featureToCot - leaves the feature it is given as it was', async () => {
    const feat = JSON.parse(JSON.stringify(await cotToFeature(CoTParser.from_xml(WASP))));
    const before = JSON.stringify(feat);

    await featureToCot(feat);

    assert.equal(JSON.stringify(feat), before);
});

test('the other icon table covers every type once and is built only from plain names', () => {
    const entries = Object.entries(WASP_OTHER_ICONS);
    assert.equal(entries.length, 133);
    for (const [type, path] of entries) {
        assert.match(type, /^[a-z0-9]+(-[a-z0-9]+)*$/, type);
        assert.ok(path.includes('/') && !path.endsWith('.png'), path);
    }
    assert.equal(waspOtherIcon(42), undefined);
    assert.equal(waspOtherIcon('constructor'), undefined);
});
