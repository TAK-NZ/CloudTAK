import test from 'node:test';
import assert from 'node:assert';
import { TAKRole } from '@tak-ps/node-tak/lib/api/types';
import { CoTParser } from '@tak-ps/node-cot';
import { customRoles, parseCustomRoles, resetCustomRoles, withRoleChange } from '../common/custom-roles.js';
import { cotToFeature, featureToCot } from '../common/detail-extensions.js';
import { selfLocationFeature } from '../stateless/lib/profile-location.js';

const body = { longitude: 174.7, latitude: -41.3, altitude: null, accuracy: null, speed: null, bearing: null, time: null };

test('Custom Roles: the default file is the CIMS set, each with a two letter abbreviation', () => {
    resetCustomRoles();
    const { name, roles } = customRoles();

    assert.equal(name, 'CIMS');
    assert.equal(roles.length, 12);
    assert.deepEqual(roles.find((role) => role.name === 'Safety'), { name: 'Safety', abbreviation: 'SO', fallback: 'HQ' });
    assert.ok(roles.every((role) => role.abbreviation.length === 2));
});

test('Custom Roles: invalid, duplicate and built-in entries are skipped', () => {
    const parsed = parseCustomRoles(JSON.stringify({
        name: 'Test',
        roles: [
            { name: 'Safety', abbreviation: 'SO', fallback: 'HQ' },
            { name: 'safety', abbreviation: 'S2', fallback: 'HQ' },
            { name: 'Medic', abbreviation: 'MD', fallback: 'HQ' },
            { name: 'Too Long', abbreviation: 'LONG', fallback: 'HQ' },
            { name: 'No Fallback', abbreviation: 'NF', fallback: 'Boss' },
        ],
    }));

    assert.deepEqual(parsed.roles.map((role) => role.name), ['Safety']);
});

test('Custom Roles: a profile update keeps the built-in and custom role consistent', () => {
    assert.deepEqual(withRoleChange({ tak_custom_role: 'Safety' }), { tak_custom_role: 'Safety', tak_role: 'HQ' });
    // The fallback wins over a role sent alongside
    assert.equal(withRoleChange({ tak_custom_role: 'Safety', tak_role: TAKRole.MEDIC }).tak_role, 'HQ');
    assert.deepEqual(withRoleChange({ tak_role: TAKRole.MEDIC }), { tak_role: 'Medic', tak_custom_role: '' });
    assert.deepEqual(withRoleChange({ tak_custom_role: '' }), { tak_custom_role: '' });
    assert.deepEqual(withRoleChange({}), {});
    assert.throws(() => withRoleChange({ tak_custom_role: 'Astronaut' }), /Unknown role/);
});

test('Custom Roles: the attributes survive the conversion to CoT', async () => {
    const cot = await featureToCot(selfLocationFeature('test@example.com', {
        tak_role: TAKRole.HQ,
        tak_custom_role: 'Safety',
        tak_custom_role_abbreviation: 'SO',
    }, body));

    assert.deepEqual(cot.raw.event.detail?.__group?._attributes, {
        name: 'Cyan', role: 'HQ', exrole: 'Safety', abbr: 'SO',
    });
});

// The attribute names ATAK writes (GroupDetailHandler), not the `customRole` keys it keeps them in
test('Custom Roles: a custom role sent by ATAK is read', async () => {
    const cot = CoTParser.from_xml(
        '<event version="2.0" uid="ANDROID-1" type="a-f-G-U-C" how="m-g" time="2026-01-01T00:00:00Z" '
        + 'start="2026-01-01T00:00:00Z" stale="2026-01-01T00:01:00Z">'
        + '<point lat="-41.3" lon="174.7" hae="0" ce="9999999" le="9999999"/>'
        + '<detail><__group exrole="Controller" role="HQ" name="White" abbr="IC"/></detail></event>',
    );
    const feature = await cotToFeature(cot);
    assert.deepEqual({ ...feature.properties.group }, { name: 'White', role: 'HQ', exrole: 'Controller', abbr: 'IC' });
});

test('Custom Roles: the XML sent to TAK Server has the attribute names ATAK reads', async () => {
    const xml = CoTParser.to_xml(await featureToCot(selfLocationFeature('test@example.com', {
        tak_role: TAKRole.HQ,
        tak_custom_role: 'Safety',
        tak_custom_role_abbreviation: 'SO',
    }, body)));
    assert.match(xml, /<__group [^>]*exrole="Safety"/);
    assert.match(xml, /<__group [^>]*abbr="SO"/);
    assert.doesNotMatch(xml, /customRole/);
});

test('Custom Roles: an empty or overlong attribute is left out of the CoT', async () => {
    const feature = selfLocationFeature('test@example.com', { tak_role: TAKRole.HQ }, body);
    Object.assign(feature.properties.group, { exrole: 'x'.repeat(65), abbr: '' });
    const cot = await featureToCot(feature);
    assert.deepEqual(cot.raw.event.detail?.__group?._attributes, { name: 'Cyan', role: 'HQ' });
});

test('Custom Roles: a built-in role sends no custom attributes', async () => {
    const cot = await featureToCot(selfLocationFeature('test@example.com', {
        tak_role: TAKRole.MEDIC,
        tak_custom_role: '',
        tak_custom_role_abbreviation: '',
    }, body));

    assert.deepEqual(cot.raw.event.detail?.__group?._attributes, { name: 'Cyan', role: 'Medic' });
});
