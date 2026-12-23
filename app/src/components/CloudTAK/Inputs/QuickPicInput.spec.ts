import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, reactive } from 'vue';

const map = vi.hoisted(() => ({ value: null as unknown as { isLowData: boolean, mission: undefined, map: unknown, gpsCoordinates: undefined, gpsAltitude: null, worker: unknown } }));
const camera = vi.hoisted(() => ({ getPhoto: vi.fn() }));
const platform = vi.hoisted(() => ({ native: true }));
const enqueue = vi.hoisted(() => vi.fn());
const add = vi.hoisted(() => vi.fn());
const push = vi.hoisted(() => vi.fn());
const shrink = vi.hoisted(() => vi.fn());

vi.mock('../../../stores/map.ts', () => ({ useMapStore: () => map.value }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@capacitor/camera', () => ({
    Camera: camera,
    CameraResultType: { Uri: 'uri' },
    CameraSource: { Camera: 'CAMERA' },
}));
vi.mock('../../../utils/capacitor.ts', () => ({ isNativePlatform: () => platform.native }));
vi.mock('../../../base/upload-outbox.ts', () => ({ default: { enqueue } }));
vi.mock('../../../utils/photo-size.ts', async (importOriginal) => ({
    ...await importOriginal<typeof import('../../../utils/photo-size.ts')>(),
    shrinkPhoto: shrink,
}));
vi.mock('../util/FloatingPane.vue', () => ({
    default: defineComponent({ render() { return h('div', [this.$slots.header?.(), this.$slots.default?.(), this.$slots.footer?.()]); } }),
}));

import QuickPicInput from './QuickPicInput.vue';
import { PHOTO_FULL_STORAGE_KEY } from '../../../utils/photo-size.ts';

function memoryStorage(): void {
    const store: Record<string, string> = {};
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => store[key] ?? null,
        setItem: (key: string, value: string) => { store[key] = value; },
        removeItem: (key: string) => { delete store[key]; },
        clear: () => { for (const key of Object.keys(store)) delete store[key]; },
    });
}

const mounted: Array<{ unmount(): void }> = [];

function open() {
    const wrapper = mount(QuickPicInput, { props: { uid: 'u1' } });
    mounted.push(wrapper);
    return wrapper;
}

beforeEach(() => {
    memoryStorage();
    platform.native = true;
    map.value = reactive({
        isLowData: false,
        mission: undefined,
        map: { getCenter: () => ({ lng: 175, lat: -37 }), getZoom: () => 10, flyTo: vi.fn() },
        gpsCoordinates: undefined,
        gpsAltitude: null,
        worker: { db: { add }, sync: { pushUploads: push } },
    });
    camera.getPhoto.mockReset();
    camera.getPhoto.mockRejectedValue(new Error('User cancelled'));
    enqueue.mockReset();
    enqueue.mockImplementation(async (file: File) => ({ id: 'u1', sha256: 'a'.repeat(64), size: file.size }));
    add.mockReset();
    push.mockReset();
    shrink.mockReset();
    shrink.mockImplementation(async (file: File) => file);
});

afterEach(() => {
    mounted.splice(0).forEach((w) => w.unmount());
    vi.unstubAllGlobals();
});

describe('CloudTAK/Inputs/QuickPicInput', () => {
    it('opens the camera straight away at the usual size with Data saver off', async () => {
        const wrapper = open();
        await flushPromises();
        expect(camera.getPhoto).toHaveBeenCalledWith(expect.objectContaining({ quality: 80, width: 1600 }));
        expect(wrapper.find('[data-testid="photo-size"]').exists()).toBe(false);
    });

    it('waits for the Take Photo button with Data saver on, and shows the size choice', async () => {
        map.value.isLowData = true;
        const wrapper = open();
        await flushPromises();
        expect(camera.getPhoto).not.toHaveBeenCalled();
        expect(wrapper.find('[data-testid="photo-size"]').exists()).toBe(true);
        expect(wrapper.find('[data-testid="size-small"]').attributes('aria-pressed')).toBe('true');
    });

    it('asks the camera for the smaller picture by default with Data saver on', async () => {
        map.value.isLowData = true;
        const wrapper = open();
        await wrapper.find('button.btn-primary.w-100').trigger('click');
        await flushPromises();
        expect(camera.getPhoto).toHaveBeenCalledWith(expect.objectContaining({ quality: 60, width: 1024 }));
    });

    it('asks for full size when the person chooses it, and remembers that on this device', async () => {
        map.value.isLowData = true;
        const wrapper = open();
        await wrapper.find('[data-testid="size-full"]').trigger('click');
        expect(localStorage.getItem(PHOTO_FULL_STORAGE_KEY)).toBe('true');
        await wrapper.find('button.btn-primary.w-100').trigger('click');
        await flushPromises();
        expect(camera.getPhoto).toHaveBeenCalledWith(expect.objectContaining({ quality: 80, width: 1600 }));
        const again = open();
        await flushPromises();
        expect(again.find('[data-testid="size-full"]').attributes('aria-pressed')).toBe('true');
    });

    it('puts the marker on the map before anything is sent, with the hash of the photo', async () => {
        platform.native = false;
        const order: string[] = [];
        enqueue.mockImplementation(async (file: File) => { order.push('queued'); return { id: 'u1', sha256: 'b'.repeat(64), size: file.size }; });
        add.mockImplementation(async () => { order.push('marker'); });
        push.mockImplementation(() => { order.push('push'); });

        const file = new File([new Uint8Array(10)], 'IMG_1.jpg', { type: 'image/jpeg' });
        const wrapper = open();
        const input = wrapper.find('input[type="file"]');
        Object.defineProperty(input.element, 'files', { value: [file], configurable: true });
        await input.trigger('change');
        await flushPromises();

        expect(order).toEqual(['queued', 'marker', 'push']);
        const feature = add.mock.calls[0][0] as { properties: { attachments: string[], type: string }, id: string };
        expect(feature.properties.attachments).toEqual(['b'.repeat(64)]);
        expect(enqueue).toHaveBeenCalledWith(file, expect.objectContaining({ kind: 'attachment', feature: feature.id }));
    });

    it('queues the photo for the open Data Sync too', async () => {
        platform.native = false;
        (map.value as unknown as { mission: unknown }).mission = { meta: { guid: 'guid-1' } };
        const file = new File([new Uint8Array(10)], 'IMG_1.jpg', { type: 'image/jpeg' });
        const wrapper = open();
        const input = wrapper.find('input[type="file"]');
        Object.defineProperty(input.element, 'files', { value: [file], configurable: true });
        await input.trigger('change');
        await flushPromises();
        expect(enqueue).toHaveBeenCalledWith(file, expect.objectContaining({ mission: 'guid-1' }));
    });

    it('makes a browser photo smaller with Data saver on, and leaves it alone with it off', async () => {
        platform.native = false;
        const file = new File([new Uint8Array(10)], 'IMG_1.jpg', { type: 'image/jpeg' });
        const small = new File([new Uint8Array(5)], 'IMG_1.jpg', { type: 'image/jpeg' });
        shrink.mockResolvedValue(small);

        map.value.isLowData = true;
        const lowData = open();
        const input = lowData.find('input[type="file"]');
        Object.defineProperty(input.element, 'files', { value: [file], configurable: true });
        await input.trigger('change');
        await flushPromises();
        expect(shrink).toHaveBeenCalledWith(file, expect.objectContaining({ width: 1024, quality: 60 }));
        expect(enqueue).toHaveBeenCalledWith(small, expect.anything());

        shrink.mockClear();
        enqueue.mockClear();
        map.value.isLowData = false;
        const normal = open();
        const input2 = normal.find('input[type="file"]');
        Object.defineProperty(input2.element, 'files', { value: [file], configurable: true });
        await input2.trigger('change');
        await flushPromises();
        expect(shrink).not.toHaveBeenCalled();
        expect(enqueue).toHaveBeenCalledWith(file, expect.anything());
    });
});
