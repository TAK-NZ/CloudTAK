import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, reactive } from 'vue';

const map = vi.hoisted(() => ({ value: null as unknown as { isLowData: boolean, mission: undefined, map: unknown, gpsCoordinates: undefined, gpsAltitude: null, worker: unknown } }));
const camera = vi.hoisted(() => ({ getPhoto: vi.fn() }));
const platform = vi.hoisted(() => ({ native: true }));
const upload = vi.hoisted(() => vi.fn());
const shrink = vi.hoisted(() => vi.fn());

vi.mock('../../../stores/map.ts', () => ({ useMapStore: () => map.value }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@capacitor/camera', () => ({
    Camera: camera,
    CameraResultType: { Uri: 'uri' },
    CameraSource: { Camera: 'CAMERA' },
}));
vi.mock('../../../utils/capacitor.ts', () => ({ isNativePlatform: () => platform.native }));
vi.mock('../../../std.ts', () => ({ std: upload, stdurl: (path: string) => new URL(path, 'https://tak.example.com') }));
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
        worker: { db: { add: vi.fn() } },
    });
    camera.getPhoto.mockReset();
    camera.getPhoto.mockRejectedValue(new Error('User cancelled'));
    upload.mockReset();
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

    it('makes a browser photo smaller with Data saver on, and leaves it alone with it off', async () => {
        platform.native = false;
        upload.mockResolvedValue({ hash: 'abc' });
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
        expect(upload).toHaveBeenCalledTimes(1);
        expect(((upload.mock.calls[0][1] as { body: FormData }).body.get('file') as File).size).toBe(5);

        shrink.mockClear();
        upload.mockClear();
        map.value.isLowData = false;
        const normal = open();
        const input2 = normal.find('input[type="file"]');
        Object.defineProperty(input2.element, 'files', { value: [file], configurable: true });
        await input2.trigger('change');
        await flushPromises();
        expect(shrink).not.toHaveBeenCalled();
        expect(((upload.mock.calls[0][1] as { body: FormData }).body.get('file') as File).size).toBe(10);
    });
});
