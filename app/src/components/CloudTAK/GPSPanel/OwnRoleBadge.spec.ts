import 'fake-indexeddb/auto';
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OwnRoleBadge from './OwnRoleBadge.vue';
import { db } from '../../../database.ts';
import type { Profile } from '../../../types.ts';

const mounted: Array<{ unmount(): void }> = [];

async function profile(values: Record<string, string>) {
    await db.profile.bulkPut(Object.entries(values).map(([key, value]) => ({ key: key as keyof Profile, value })));
}

async function show(text: string | null) {
    const wrapper = mount(OwnRoleBadge);
    mounted.push(wrapper);
    await vi.waitFor(() => {
        expect(wrapper.find('[data-test="own-role"]').exists()).toBe(text !== null);
        if (text !== null) expect(wrapper.text()).toBe(text);
    });
    return wrapper;
}

beforeEach(async () => db.profile.clear());
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()));

describe('OwnRoleBadge', () => {
    it('shows the letters of a role in the team colour, as the dot does on the map', async () => {
        await profile({ tak_group: 'Red', tak_role: 'Team Lead' });
        const badge = (await show('TL')).find('[data-test="own-role"]');

        expect(badge.attributes('title')).toBe('Team Lead, Red team');
        const style = (badge.element as HTMLElement).style;
        expect(style.backgroundColor).toBe('rgb(255, 0, 0)');
        expect(style.color).toBe('rgb(0, 0, 0)');
    });

    it('shows the letters and name of a custom role', async () => {
        await profile({ tak_group: 'White', tak_role: 'HQ', tak_custom_role: 'Controller', tak_custom_role_abbreviation: 'IC' });
        const badge = (await show('IC')).find('[data-test="own-role"]');

        expect(badge.attributes('title')).toBe('Controller, White team');
        expect((badge.element as HTMLElement).style.borderColor).toBe('rgb(0, 0, 0)');
    });

    it('is a plain dot for a Team Member', async () => {
        await profile({ tak_group: 'Cyan', tak_role: 'Team Member' });
        expect((await show('')).find('[data-test="own-role"]').attributes('title')).toBe('Team Member, Cyan team');
    });

    it('follows a change of role', async () => {
        await profile({ tak_group: 'Blue', tak_role: 'Medic' });
        const wrapper = await show('+');

        await profile({ tak_role: 'Team Lead' });
        await vi.waitFor(() => expect(wrapper.text()).toBe('TL'));
    });

    it('is not drawn before the profile is there', async () => {
        await show(null);
    });
});
