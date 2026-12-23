<template>
    <FloatingPane
        :uid='uid'
        @close='emit("close")'
    >
        <template #header>
            <IconCamera
                :size='24'
                stroke='1'
                class='ms-2'
            />
            <div
                class='mx-2 text-sm text-truncate'
                v-text='"Quick Pic"'
            />
        </template>

        <TablerLoading
            v-if='stage === "capturing"'
            desc='Waiting for photo...'
        />
        <TablerLoading
            v-else-if='stage === "uploading"'
            desc='Uploading photo...'
        />
        <TablerLoading
            v-else-if='stage === "saving"'
            desc='Creating marker...'
        />
        <template v-else>
            <TablerInlineAlert
                v-if='error'
                title='An Error Occurred'
                :description='error.message'
            />
            <p
                v-else
                class='text-secondary m-0'
            >
                Take a photo to create a marker at your current location
            </p>
            <!-- TAK.NZ: with Data saver on the photo is made smaller, unless the person chooses full size (#355) -->
            <div
                v-if='mapStore.isLowData && stage === "idle"'
                class='card card-body mt-3 d-flex flex-column gap-2'
                data-testid='photo-size'
            >
                <div class='fw-semibold'>
                    Photo size
                </div>
                <div
                    class='btn-group w-100'
                    role='group'
                    aria-label='Photo size'
                >
                    <button
                        type='button'
                        class='btn btn-sm'
                        :class='preferFull ? "btn-outline-primary" : "btn-primary"'
                        :aria-pressed='!preferFull'
                        data-testid='size-small'
                        @click='chooseFull(false)'
                    >
                        Data saver size
                    </button>
                    <button
                        type='button'
                        class='btn btn-sm'
                        :class='preferFull ? "btn-primary" : "btn-outline-primary"'
                        :aria-pressed='preferFull'
                        data-testid='size-full'
                        @click='chooseFull(true)'
                    >
                        Full size
                    </button>
                </div>
                <div class='small text-secondary'>
                    {{ preferFull ? 'Full size keeps all the detail and takes longer to send on this link.' : 'The photo is made smaller so it sends faster on this link.' }}
                </div>
            </div>
        </template>

        <input
            ref='fileInput'
            type='file'
            accept='image/*'
            capture='environment'
            class='d-none'
            @change='stageFile($event)'
        >

        <template #footer>
            <TablerButton
                class='btn-primary w-100'
                :disabled='stage !== "idle"'
                @click='capture'
            >
                <IconCamera
                    :size='20'
                    stroke='1'
                />
                <span class='mx-2'>Take Photo</span>
            </TablerButton>
        </template>
    </FloatingPane>
</template>

<script setup lang='ts'>
import { ref, onMounted, useTemplateRef } from 'vue';
import { useRouter } from 'vue-router';
import { v4 as randomUUID } from 'uuid';
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import type { LngLatLike } from 'maplibre-gl';
import { IconCamera } from '@tabler/icons-vue';
import {
    TablerButton,
    TablerLoading,
    TablerInlineAlert,
} from '@tak-ps/vue-tabler';
import FloatingPane from '../util/FloatingPane.vue';
import { std, stdurl } from '../../../std.ts';
import { isNativePlatform } from '../../../utils/capacitor.ts';
import { quickPicName, quickPicFeature } from '../../../utils/quick-pic.ts';
import { useMapStore } from '../../../stores/map.ts';
import { PHOTO_SMALL, photoSettings, readPreferFull, savePreferFull, shrinkPhoto } from '../../../utils/photo-size.ts';

type Stage = 'idle' | 'capturing' | 'uploading' | 'saving';

defineProps({
    uid: {
        type: String,
        required: true
    }
});

const emit = defineEmits<{
    (e: 'close'): void;
}>();

const router = useRouter();
const mapStore = useMapStore();

const stage = ref<Stage>('idle');
const error = ref<Error | undefined>();
const fileInput = useTemplateRef<HTMLInputElement>('fileInput');

const preferFull = ref(readPreferFull());

// TAK.NZ: with Data saver on the person sees the photo size first, so the camera waits for the Take Photo button
onMounted(() => {
    if (!mapStore.isLowData) void capture();
});

function chooseFull(on: boolean): void {
    preferFull.value = on;
    savePreferFull(on);
}

async function capture(): Promise<void> {
    error.value = undefined;

    if (!isNativePlatform()) {
        fileInput.value?.click();
        return;
    }

    stage.value = 'capturing';
    const size = photoSettings(mapStore.isLowData, preferFull.value);

    let file: File;
    try {
        const photo = await Camera.getPhoto({
            source: CameraSource.Camera,
            resultType: CameraResultType.Uri,
            quality: size.quality,
            width: size.width,
            correctOrientation: true,
            saveToGallery: false,
        });

        if (!photo.webPath) throw new Error('Camera returned no image');

        const blob = await (await fetch(photo.webPath)).blob();
        file = new File([blob], `${quickPicName()}.${photo.format || 'jpeg'}`, {
            type: blob.type || 'image/jpeg'
        });
    } catch (err) {
        if (isCancel(err)) {
            emit('close');
        } else {
            fail(err);
        }
        return;
    }

    await submit(file);
}

function stageFile(event: Event): void {
    const target = event.target as HTMLInputElement;
    const file = target.files?.[0];
    target.value = '';
    if (!file) return;

    // The phone's camera plugin sizes the photo itself. The browser's file picker returns whatever the camera made
    const small = photoSettings(mapStore.isLowData, preferFull.value) === PHOTO_SMALL;
    void (small ? shrinkPhoto(file, PHOTO_SMALL) : Promise.resolve(file)).then(submit);
}

async function submit(file: File): Promise<void> {
    try {
        stage.value = 'uploading';

        const url = stdurl('/api/attachment');
        if (mapStore.mission) url.searchParams.set('mission', mapStore.mission.meta.guid);

        const body = new FormData();
        body.append('file', file);

        const res = await std(url, { method: 'PUT', body, timeout: 120000 }) as { hash?: string };
        if (!res.hash) throw new Error('Upload returned no attachment hash');

        stage.value = 'saving';

        const center = mapStore.map.getCenter();
        const gps = mapStore.gpsCoordinates;
        const coordinates: [number, number] = gps
            ? [gps.lng, gps.lat]
            : [center.lng, center.lat];

        const id = randomUUID();

        const feat = quickPicFeature({
            id,
            hash: res.hash,
            callsign: file.name.replace(/\.[^.]*$/, ''),
            coordinates,
            altitude: gps ? mapStore.gpsAltitude : null,
        });

        await mapStore.worker.db.add(feat, { authored: true });

        mapStore.map.flyTo({
            center: coordinates as LngLatLike,
            zoom: Math.max(mapStore.map.getZoom(), 14)
        });

        emit('close');

        await router.push(`/cot/${id}`);
    } catch (err) {
        fail(err);
    }
}

function isCancel(err: unknown): boolean {
    const message = err instanceof Error ? err.message : String(err);
    return /cancel/i.test(message);
}

function fail(err: unknown): void {
    stage.value = 'idle';
    error.value = err instanceof Error ? err : new Error(String(err));
}
</script>
