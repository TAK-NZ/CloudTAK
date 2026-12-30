import test from 'node:test';
import assert from 'node:assert';
import { TAKRole } from '@tak-ps/node-tak/lib/api/types';
import { customRoles, parseCustomRoles, resetCustomRoles, withRoleChange } from '../common/custom-roles.js';
import { featureToCot } from '../common/detail-extensions.js';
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
        name: 'Cyan', role: 'HQ', customRole: 'Safety', customRoleAbbreviation: 'SO',
    });
});

test('Custom Roles: an empty or overlong attribute is left out of the CoT', async () => {
    const feature = selfLocationFeature('test@example.com', { tak_role: TAKRole.HQ }, body);
    Object.assign(feature.properties.group, { customRole: 'x'.repeat(65), customRoleAbbreviation: '' });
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
