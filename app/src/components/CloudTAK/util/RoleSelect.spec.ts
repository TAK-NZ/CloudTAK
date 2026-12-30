import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const GET = vi.hoisted(() => vi.fn());
vi.mock('../../../std.ts', () => ({ server: { GET } }));

import RoleSelect from './RoleSelect.vue';

const roles = { name: 'CIMS', roles: [{ name: 'Safety', abbreviation: 'SO', fallback: 'HQ' }] };

async function open(props: { role: 'HQ' | 'Team Member', customRole?: string }) {
    const wrapper = mount(RoleSelect, { props: { team: 'Red', ...props } });
    await flushPromises();
    return wrapper;
}

beforeEach(() => {
    GET.mockReset();
    GET.mockResolvedValue({ data: roles });
});

describe('RoleSelect', () => {
    it('groups the built-in and configured roles, each with its dot letters', async () => {
        const wrapper = await open({ role: 'Team Member' });

        expect(wrapper.findAll('optgroup').map((g) => g.attributes('label'))).toEqual(['Field roles', 'CIMS']);
        const options = wrapper.findAll('option').map((o) => o.text());
        expect(options).toContain('Team Member');
        expect(options).toContain('Team Lead (TL)');
        expect(options).toContain('Safety (SO)');
    });

    it('selects a custom role over its fallback and shows its letters', async () => {
        const wrapper = await open({ role: 'HQ', customRole: 'Safety' });

        expect(wrapper.find('select').element.value).toBe('Safety');
        expect(wrapper.find('svg').text()).toBe('SO');
    });

    it('reports a custom role with its fallback, and a built-in role without a custom one', async () => {
        const wrapper = await open({ role: 'Team Member' });

        await wrapper.find('select').setValue('Safety');
        await wrapper.find('select').setValue('Medic');

        expect(wrapper.emitted('select')).toEqual([
            [{ tak_role: 'HQ', tak_custom_role: 'Safety' }],
            [{ tak_role: 'Medic', tak_custom_role: '' }]
        ]);
    });

    it('still shows the current custom role when the list cannot be loaded', async () => {
        GET.mockResolvedValue({ error: { message: 'offline' } });
        vi.spyOn(console, 'warn').mockImplementation(() => {});

        const wrapper = await open({ role: 'HQ', customRole: 'Safety' });

        expect(wrapper.find('select').element.value).toBe('Safety');
    });
});
