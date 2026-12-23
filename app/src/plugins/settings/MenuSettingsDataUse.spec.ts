/* eslint-disable vue/one-component-per-file */
import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, reactive } from 'vue';

const map = vi.hoisted(() => ({ value: null as unknown as { isLowData: boolean, isOnline: boolean } }));
vi.mock('../../stores/map.ts', () => ({ useMapStore: () => map.value }));
vi.mock('../../stores/device.ts', () => ({
    useDeviceStore: () => ({ network: { lowDataSetting: 'auto', setLowDataSetting: vi.fn() } }),
}));
vi.mock('../../utils/time-settings.ts', () => ({ useFormatTime: () => () => '12:47' }));
vi.mock('../../components/CloudTAK/util/MenuTemplate.vue', () => ({
    default: defineComponent({ render() { return h('div', this.$slots.default?.()); } }),
}));
vi.mock('../../components/CloudTAK/util/StandardItem.vue', () => ({
    default: defineComponent({ render() { return h('div', this.$slots.default?.()); } }),
}));
vi.mock('@tak-ps/vue-tabler', () => ({ TablerEnum: defineComponent({ render() { return h('div'); } }) }));

import MenuSettingsDataUse from './MenuSettingsDataUse.vue';
import { deferred } from '../../stores/modules/deferred-downloads.ts';
import * as downloads from '../../stores/modules/deferred-downloads.ts';

const syncIconsNow = vi.fn(async () => undefined);
let stop: (() => void) | undefined;
const mounted: Array<{ unmount(): void }> = [];

async function open() {
    const wrapper = mount(MenuSettingsDataUse);
    mounted.push(wrapper);
    await flushPromises();
    return wrapper;
}

beforeEach(() => {
    map.value = reactive({ isLowData: true, isOnline: true });
    deferred.iconsets = 0;
    deferred.sprites = 0;
    deferred.running = false;
    deferred.total = 0;
    deferred.lastUpdated = null;
    deferred.error = null;
    syncIconsNow.mockReset();
    syncIconsNow.mockResolvedValue(undefined);
    stop = downloads.initDeferredDownloads({ syncIconsNow });
});

afterEach(() => {
    stop?.();
    mounted.splice(0).forEach((w) => w.unmount());
});

describe('Settings/MenuSettingsDataUse, what Data saver holds back', () => {
    it('lists what waits and offers Update now', async () => {
        deferred.iconsets = 2;
        deferred.sprites = 1;
        const wrapper = await open();
        const card = wrapper.find('[data-testid="deferred-card"]');
        expect(card.text()).toContain('Waiting for a better link');
        expect(wrapper.find('[data-testid="deferred-iconsets"]').text()).toBe('2 waiting');
        expect(wrapper.find('[data-testid="deferred-sprites"]').text()).toBe('Refresh waiting');
        expect(card.text()).toContain('Only when you start one');
        expect(wrapper.find('[data-testid="update-now"]').attributes('disabled')).toBeUndefined();
    });

    it('fetches everything when Update now is tapped', async () => {
        deferred.iconsets = 2;
        const wrapper = await open();
        await wrapper.find('[data-testid="update-now"]').trigger('click');
        await flushPromises();
        expect(syncIconsNow).toHaveBeenCalledTimes(1);
        expect(wrapper.find('[data-testid="deferred-done"]').text()).toBe('Last updated 12:47. Nothing is waiting.');
        expect(wrapper.find('[data-testid="update-now"]').exists()).toBe(false);
    });

    it('shows progress while it runs and cannot be tapped again', async () => {
        deferred.iconsets = 1;
        deferred.total = 2;
        deferred.running = true;
        const wrapper = await open();
        expect(wrapper.find('[data-testid="deferred-iconsets"]').text()).toBe('1 of 2');
        expect(wrapper.find('[data-testid="update-now"]').attributes('disabled')).toBeDefined();
    });

    it('cannot be tapped without a connection', async () => {
        deferred.iconsets = 1;
        map.value.isOnline = false;
        const wrapper = await open();
        expect(wrapper.find('[data-testid="update-now"]').attributes('disabled')).toBeDefined();
    });

    it('says what failed', async () => {
        deferred.iconsets = 1;
        syncIconsNow.mockRejectedValue(new Error('server said no'));
        const wrapper = await open();
        await wrapper.find('[data-testid="update-now"]').trigger('click');
        await flushPromises();
        expect(wrapper.find('[data-testid="deferred-error"]').text()).toContain('server said no');
    });

    it('is not shown when Data saver is off and nothing was held back', async () => {
        map.value.isLowData = false;
        const wrapper = await open();
        expect(wrapper.find('[data-testid="deferred-card"]').exists()).toBe(false);
    });

    it('says Up to date with Data saver on and nothing waiting', async () => {
        const wrapper = await open();
        expect(wrapper.find('[data-testid="deferred-card"]').text()).toContain('Up to date');
        expect(wrapper.find('[data-testid="update-now"]').exists()).toBe(false);
    });
});
