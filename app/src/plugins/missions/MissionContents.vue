<template>
    <MenuTemplate
        name='Mission Files'
        :zindex='0'
        :back='false'
        :border='false'
        :standalone='false'
    >
        <template #buttons>
            <TablerIconButton
                v-if='!upload && props.subscription.role && props.subscription.role.permissions.includes("MISSION_WRITE")'
                title='Upload File'
                @click='upload = true'
            >
                <IconPlus
                    :size='32'
                    stroke='1'
                />
            </TablerIconButton>
        </template>

        <!-- TAK.NZ: files of this Data Sync that are waiting to be sent (TAK-NZ/CloudTAK#355) -->
        <div
            v-if='pending.length'
            class='px-2 py-2 d-flex flex-column gap-2'
            data-testid='mission-uploads'
        >
            <div class='small text-secondary'>
                Waiting to be sent
            </div>
            <UploadStatusRow
                v-for='row of pending'
                :key='row.id'
                :upload='row'
            />
        </div>
        <TablerLoading
            v-if='loading'
        />
        <TablerAlert
            v-else-if='error'
            :err='error'
        />
        <div
            v-else-if='upload'
            class='mx-2'
        >
            <QueuedUpload
                kind='mission-file'
                :mission='props.subscription.guid'
                :mission-token='props.subscription.missiontoken'
                @error='error = $event'
                @cancel='upload = false'
                @done='upload = false'
            />
        </div>

        <TablerNone
            v-else-if='!contents || !contents.length'
            label='No Files'
            :create='false'
        />
        <template v-else>
            <div
                v-if='contents.length'
                class='px-2 py-2'
            >
                <TablerPillGroup
                    v-model='mode'
                    :options='[
                        { value: "photos", label: "Photos" },
                        { value: "files", label: "Files" }
                    ]'
                >
                    <template #option='{ option }'>
                        <IconPhoto
                            v-if='option.value === "photos"'
                            class='me-1'
                            :size='20'
                            stroke='1'
                        />
                        <IconFiles
                            v-else
                            class='me-1'
                            :size='20'
                            stroke='1'
                        />
                        {{ option.label }}
                    </template>
                </TablerPillGroup>
            </div>
            <TablerNone
                v-if='!filteredContents.length'
                :label='mode === "photos" ? "No Photos" : "No Files"'
                :create='false'
            />
            <div
                v-if='mode === "photos"'
                class='w-100 d-flex flex-wrap align-items-center justify-content-center'
            >
                <div
                    v-for='content in filteredContents'
                    :key='content.uid'
                    class='px-2 py-2 cloudtak-hover rounded'
                >
                    <div
                        class='d-flex align-items-center justify-content-center'
                        style='
                            height: 200px;
                            width: 200px;
                        '
                    >
                        <img
                            class='cursor-pointer'
                            style='max-height: 180px; max-width: 100%; object-fit: contain;'
                            :src='downloadAssetUrl(content.hash, content.name)'
                            @click='openAttachment(content)'
                        >
                    </div>

                    <div
                        class='d-flex align-items-center pt-2'
                        style='
                            height: 30px;
                            width: 200px;
                        '
                    >
                        <span
                            class='mx-2 text-truncate'
                            style='max-width: 140px;'
                            v-text='content.name'
                        />

                        <div class='ms-auto d-flex'>
                            <TablerIconButton
                                v-if='markerFor(content) || exifLocations.has(content.hash)'
                                title='Zoom to Photo Location'
                                @click='flyToPhoto(content)'
                            >
                                <IconMapPin
                                    :size='24'
                                    stroke='1'
                                    color='currentColor'
                                    class='cursor-pointer'
                                />
                            </TablerIconButton>
                            <TablerDelete
                                v-if='props.subscription.role && props.subscription.role.permissions.includes("MISSION_WRITE")'
                                displaytype='icon'
                                :size='24'
                                @delete='deleteFile(content.hash)'
                            />
                            <TablerIconButton
                                title='Download Asset'
                                @click='props.subscription.contents.download(content.name, content.hash)'
                            >
                                <IconDownload
                                    :size='24'
                                    stroke='1'
                                    color='currentColor'
                                    class='cursor-pointer'
                                />
                            </TablerIconButton>
                        </div>
                    </div>
                </div>
            </div>

            <template v-else>
                <StandardItem
                    v-for='content in filteredContents'
                    :key='content.uid'
                    class='col-12 d-flex px-2 py-2 mb-2'
                >
                    <div
                        style='width: calc(100% - 120px)'
                    >
                        <div class='col-12'>
                            <div
                                class='text-break'
                                v-text='content.name'
                            />
                            <div>
                                <span
                                    class='subheader'
                                    v-text='content.submitter'
                                /> - <span class='subheader'>
                                    <Time :date='content.submissionTime' />
                                </span>
                            </div>
                        </div>
                    </div>
                    <div class='col-auto'>
                        <div class='d-flex ms-auto'>
                            <TablerDelete
                                v-if='props.subscription.role && props.subscription.role.permissions.includes("MISSION_WRITE")'
                                displaytype='icon'
                                @delete='deleteFile(content.hash)'
                            />
                            <TablerIconButton
                                title='Import File'
                                @click='importFile(content.name, content.hash)'
                            >
                                <IconFileImport
                                    :size='32'
                                    stroke='1'
                                />
                            </TablerIconButton>
                            <TablerIconButton
                                title='Download Asset'
                                @click='props.subscription.contents.download(content.name, content.hash)'
                            >
                                <IconDownload
                                    :size='32'
                                    stroke='1'
                                    color='currentColor'
                                    class='cursor-pointer'
                                />
                            </TablerIconButton>
                        </div>
                    </div>
                </StandardItem>
            </template>
        </template>
    </MenuTemplate>
</template>

<script setup lang='ts'>
import Time from '../../components/util/Time.vue';
import { ref, computed, onMounted, watch } from 'vue';
import { Preferences } from '@capacitor/preferences';
import { from } from 'rxjs';
import { liveQuery } from '../../database.ts';
import { useObservable } from '@vueuse/rxjs';
import type { Ref } from 'vue';
import { useRouter } from 'vue-router';
import { stdurl, server } from '../../std.ts';
import Subscription from '../../base/subscription.ts';
import type { DBSubscriptionContent } from '../../database.ts';
import type { Attachment, Feature } from '../../types.ts';
import { useFloatStore } from '../../stores/float.ts';
import { useMapStore } from '../../stores/map.ts';
import { showCrosshair } from '../../utils/map-crosshair.ts';
import { photoLocation, mayHavePhotoLocation } from '../../utils/photo-location.ts';
import type { PhotoLocation } from '../../utils/photo-location.ts';
import {
    IconPlus,
    IconFileImport,
    IconDownload,
    IconMapPin,
    IconPhoto,
    IconFiles,
} from '@tabler/icons-vue';
import QueuedUpload from '../../components/util/QueuedUpload.vue';
import UploadStatusRow from '../../components/CloudTAK/UploadStatusRow.vue';
import { useUploads } from '../../utils/use-uploads.ts';
import {
    TablerIconButton,
    TablerLoading,
    TablerAlert,
    TablerNone,
    TablerDelete,
    TablerPillGroup,
} from '@tak-ps/vue-tabler';

import MenuTemplate from '../../components/CloudTAK/util/MenuTemplate.vue';
import StandardItem from '../../components/CloudTAK/util/StandardItem.vue';

const props = defineProps<{
    subscription: Subscription
}>();

const floatStore = useFloatStore();
const mapStore = useMapStore();

const router = useRouter();

const error = ref<Error | undefined>();

const mode = ref('photos');

const contents: Ref<Array<DBSubscriptionContent>> = useObservable(
    from(liveQuery(async () => {
        return await props.subscription.contents.list();
    }))
);

const features: Ref<Array<Feature> | undefined> = useObservable(
    from(liveQuery(async () => {
        return await props.subscription.feature.list();
    }))
);

/**
 * Markers that list a photo as an attachment, by the lower case hash of the photo.
 * The exact hash is the only link used: a marker without one, such as ATAK's
 * QuickPic marker, is not guessed at
 */
const markersByHash = computed<Map<string, Feature>>(() => {
    const map = new Map<string, Feature>();

    for (const feat of features.value || []) {
        const attachments = feat.properties.attachments;
        if (!Array.isArray(attachments)) continue;

        for (const hash of attachments) {
            const key = String(hash).toLowerCase();
            if (!map.has(key)) map.set(key, feat);
        }
    }

    return map;
});

function markerFor(content: DBSubscriptionContent): Feature | undefined {
    return markersByHash.value.get(content.hash.toLowerCase());
}

const filteredContents = computed(() => {
    return (contents.value || []).filter((c) => {
        const isPhoto = (
            /\.(jpg|jpeg|png|gif|webp|svg)$/i.test(c.name)
            || (c.mimeType && c.mimeType.startsWith('image/'))
        ) && (
            !/\.(tif|tiff)$/i.test(c.name)
            && c.mimeType !== 'image/tiff'
        );

        if (mode.value === 'photos') {
            return isPhoto;
        } else {
            return !isPhoto;
        }
    });
});

const upload = ref(false);
const token = ref<string | null>(null);
const tokenLoaded = ref(false);

onMounted(async () => {
    token.value = (await Preferences.get({ key: 'token' })).value;
    tokenLoaded.value = true;
});

/** Locations read from the photos' own EXIF data, by file hash */
const exifLocations = ref<Map<string, PhotoLocation>>(new Map());

// The photos have to be fetched to read them, so only look once the list is shown
watch([filteredContents, features, tokenLoaded, mode], async () => {
    // Wait for the markers too so photos that already have one are not read
    if (mode.value !== 'photos' || !tokenLoaded.value || features.value === undefined) return;

    for (const content of filteredContents.value) {
        if (
            markerFor(content)
            || exifLocations.value.has(content.hash)
            || !mayHavePhotoLocation(content.name, content.mimeType)
        ) continue;

        void photoLocation(content.hash, downloadAssetUrl(content.hash, content.name)).then((location) => {
            if (!location) return;

            exifLocations.value = new Map(exifLocations.value).set(content.hash, location);
        });
    }
}, { immediate: true });

const loading = ref(false)

async function deleteFile(hash: string) {
    await props.subscription.contents.delete(hash);
}

// TAK.NZ: a file goes into the Data Sync when the queue has sent it, not when it was picked
const uploads = useUploads();
const ofThisSync = computed(() => uploads.value.filter((row) => row.kind === 'mission-file' && row.mission === props.subscription.guid));
const pending = computed(() => ofThisSync.value.filter((row) => row.state !== 'sent'));
watch(() => ofThisSync.value.filter((row) => row.state === 'sent').length, (now, before) => {
    if (now > before) void props.subscription.fetch();
});

async function importFile(name: string, hash: string) {
    loading.value = true;

    const res = await server.POST('/api/import', {
        body: {
            name: name,
            source: 'Mission',
            source_id: hash
        }
    });
    if (res.error) throw new Error(res.error.message);

    router.push(`/menu/imports/${res.data.id}`)
}

function downloadAssetUrl(hash: string, name: string) {
    const url = stdurl(`/api/marti/api/files/${hash}`)
    if (token.value) url.searchParams.set('token', token.value);
    url.searchParams.set('name', name);
    return url.toString();
}

async function flyToPhoto(content: DBSubscriptionContent) {
    const feat = markerFor(content);

    if (!feat) {
        // No marker - use the location in the photo itself
        const location = exifLocations.value.get(content.hash);
        if (!location) return;

        showCrosshair(mapStore.map, [location.lng, location.lat]);

        // Only zoom, like ATAK does for a photo attached straight to a Data Sync.
        // Jump like COT.flyTo does so every zoom to a location behaves the same
        mapStore.map.flyTo({
            center: [location.lng, location.lat],
            zoom: Math.max(mapStore.map.getZoom(), 16),
            speed: Infinity
        });

        return;
    }

    if (feat.geometry.type === 'Point') {
        showCrosshair(mapStore.map, [feat.geometry.coordinates[0], feat.geometry.coordinates[1]]);
    }

    const cot = await mapStore.worker.db.get(String(feat.id), {
        mission: true
    });

    if (cot) {
        cot.flyTo();
    } else if (feat.geometry.type === 'Point') {
        mapStore.map.flyTo({
            center: [feat.geometry.coordinates[0], feat.geometry.coordinates[1]],
            zoom: Math.max(mapStore.map.getZoom(), 14)
        });
    }
}

function openAttachment(content: DBSubscriptionContent) {
    const ext = content.name.split('.').pop();
    floatStore.addAttachment({
        hash: content.hash,
        name: content.name,
        ext: ext ? `.${ext}` : '',
        url: downloadAssetUrl(content.hash, content.name),
        size: content.size,
        created: content.submissionTime
    } as Attachment);
}
</script>
