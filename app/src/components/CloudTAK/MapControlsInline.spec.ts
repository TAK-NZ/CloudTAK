import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { h, ref } from 'vue';
import ControlManager from '../../stores/modules/controls.ts';

let controls = new ControlManager();

vi.mock('../../stores/map.ts', () => ({
    useMapStore: () => ({ controls })
}));

// The real dropdown teleports and needs a click to open - render both slots so the menu is inspectable
vi.mock('@tak-ps/vue-tabler', async () => {
    const { defineComponent } = await import('vue');
    return {
        TablerDropdown: defineComponent({
            template: '<div class="dropdown-stub"><slot /><div class="dropdown-menu-stub"><slot name="dropdown" /></div></div>'
        })
    };
});

import MapControlsInline from './MapControlsInline.vue';

const icon = { render: () => h('svg') };

function mountRow(room: number) {
    return mount(MapControlsInline, { props: { room } });
}

// Four of CloudTAK's own controls, then plugin controls
function addControls(plugins = 0): void {
    for (const [i, key] of ['search', 'compass', 'zoom-in', 'zoom-out'].entries()) {
        controls.addControl({ key, group: 'map', order: (i + 1) * 100, icon, title: key, onClick: vi.fn() });
    }
    for (let i = 0; i < plugins; i++) {
        controls.addControl({ key: `plugin-${i}`, icon, title: `Plugin ${i}`, onClick: vi.fn() });
    }
}

const keys = (wrapper: ReturnType<typeof mountRow>): string[] => {
    return wrapper.findAll('.cloudtak-ctrl-inline-btn').map((b) => b.attributes('data-control') as string);
};

describe('MapControlsInline', () => {
    beforeEach(() => {
        controls = new ControlManager();
    });

    it('draws nothing without controls', () => {
        expect(mountRow(1000).find('[data-test="inline-controls"]').exists()).toBe(false);
    });

    it('shows every control in order, with no overflow button, when they fit', () => {
        addControls();
        const wrapper = mountRow(400);

        expect(keys(wrapper)).toEqual(['search', 'compass', 'zoom-in', 'zoom-out']);
        expect(wrapper.find('[data-control="overflow"]').exists()).toBe(false);
    });

    it('puts what does not fit into the More Controls menu, plugins first, keeping CloudTAK\'s own in the bar', () => {
        addControls(3);
        // 4 own controls take 4 x 42 + 12 for the divider = 180, plus 42 for the overflow button
        const wrapper = mountRow(222);

        expect(keys(wrapper)).toEqual(['search', 'compass', 'zoom-in', 'zoom-out', 'overflow']);
        expect(wrapper.findAll('[data-overflow-control]').map((c) => c.attributes('data-overflow-control')))
            .toEqual(['plugin-0', 'plugin-1', 'plugin-2']);
    });

    it('never hides a control without offering the menu', () => {
        addControls(2);

        for (let room = 0; room <= 400; room += 7) {
            const wrapper = mountRow(room);
            const inBar = keys(wrapper).filter((k) => k !== 'overflow').length;
            const inMenu = wrapper.findAll('[data-overflow-control]').length;

            expect(inBar + inMenu, `room ${room}`).toBe(6);
            if (inMenu > 0) expect(wrapper.find('[data-control="overflow"]').exists(), `room ${room}`).toBe(true);
        }
    });

    it('opens everything in the menu when there is hardly any room', () => {
        addControls();
        const wrapper = mountRow(30);

        expect(keys(wrapper)).toEqual(['overflow']);
        expect(wrapper.findAll('[data-overflow-control]')).toHaveLength(4);
    });

    it('runs a control from the bar and from the menu', async () => {
        const onBar = vi.fn();
        const onMenu = vi.fn();
        controls.addControl({ key: 'a', group: 'map', order: 100, icon, title: 'A', onClick: onBar });
        controls.addControl({ key: 'b', group: 'map', order: 200, icon, title: 'B', onClick: onMenu });
        controls.addControl({ key: 'c', group: 'map', order: 300, icon, title: 'C', onClick: vi.fn() });
        // A (54 with its divider) and the overflow button (42) fit, B and C do not
        const wrapper = mountRow(100);

        await wrapper.find('[data-control="a"]').trigger('click');
        await wrapper.find('[data-overflow-control="b"]').trigger('click');
        expect(onBar).toHaveBeenCalledTimes(1);
        expect(onMenu).toHaveBeenCalledTimes(1);
    });

    it('shows the badge of a control hidden in the menu on the button that opens it', async () => {
        const badge = ref<{ label: string, text?: string } | undefined>();
        controls.addControl({ key: 'a', group: 'map', order: 100, icon, title: 'A', onClick: vi.fn() });
        controls.addControl({ key: 'wasp', icon, title: 'WASP', badge, onClick: vi.fn() });
        const wrapper = mountRow(60);

        const more = wrapper.find('[data-control="overflow"]');
        expect(more.find('.cloudtak-ctrl-badge').exists()).toBe(false);

        badge.value = { label: '3 alarms', text: '3' };
        await wrapper.vm.$nextTick();
        expect(more.find('.cloudtak-ctrl-badge').exists()).toBe(true);
        expect(more.attributes('aria-label')).toBe('More Controls - 3 alarms');
        expect(wrapper.find('[data-overflow-control="wasp"] .badge').text()).toBe('3');
    });

    it('separates groups with a divider and labels a control in the bar', () => {
        controls.addControl({ key: 'a', group: 'map', order: 100, icon, title: 'A', label: '45°', onClick: vi.fn() });
        controls.addControl({ key: 'b', icon, title: 'B', onClick: vi.fn() });
        const wrapper = mountRow(400);

        expect(wrapper.findAll('.cloudtak-ctrl-inline-divider')).toHaveLength(2);
        expect(wrapper.find('[data-control="a"] .cloudtak-ctrl-label').text()).toBe('45°');
    });
});
