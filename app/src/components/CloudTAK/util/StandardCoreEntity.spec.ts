import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { h } from 'vue';

vi.mock('../../../std.ts', () => ({
    server: { GET: vi.fn(async () => ({ data: { 'core::event::types': [] } })) },
}));

import StandardCoreEntity from './StandardCoreEntity.vue';
import type { CoreEntity } from '../../../types.ts';

const event = {
    id: 'e1', name: 'Waimakariri flooding', type: 'a-f-G', active: true, priority: 'high', location: 'Rakaia bridge',
    username: 'alex@example.nz', connection: null, created: '2026-12-12T09:00:00.000Z', ended: null, metadata: {},
} as unknown as CoreEntity;

describe('StandardCoreEntity', () => {
    it('shows the Event and tells when it is clicked', async () => {
        const w = mount(StandardCoreEntity, { props: { event, icon: false } });
        expect(w.text()).toContain('Waimakariri flooding');
        await w.find('.core-row').trigger('click');
        expect(w.emitted('click')).toHaveLength(1);
    });

    it('draws the footer below the line of the Event, inside the card', () => {
        const w = mount(StandardCoreEntity, {
            props: { event, icon: false },
            slots: { footer: () => h('div', { class: 'plugin-row' }, 'Checklist 7/12') },
        });
        const row = w.find('.plugin-row');
        expect(row.exists()).toBe(true);
        expect(w.find('.core-row').element.contains(row.element)).toBe(true);
        // Not in the line with the name, which keeps its own row
        expect(w.find('.core-row > div').element.contains(row.element)).toBe(false);
    });
});
