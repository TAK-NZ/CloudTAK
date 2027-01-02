<template>
    <PropertySection
        label='Attachments'
        :count='files.length'
    >
        <template #actions>
            <TablerIconButton
                v-if='edit && !upload'
                title='Add Attachment'
                @click='upload = true'
            >
                <IconPlus
                    :size='20'
                    stroke='1'
                />
            </TablerIconButton>
        </template>

        <TablerLoading
            v-if='loading'
            :inline='true'
            class='my-2'
        />
        <div
            v-else-if='error'
            class='py-1'
        >
            <TablerInlineAlert
                severity='danger'
                title='Failed to load Attachments'
                :description='error.message'
            />
            <TablerButton
                class='w-100'
                @click='refresh'
            >
                Retry
            </TablerButton>
        </div>
        <Upload
            v-else-if='upload'
            :url='uploadURL()'
            method='PUT'
            :immediate='true'
            @cancel='upload = false'
            @done='uploadComplete($event)'
        />
        <div
            v-else-if='!files.length'
            class='attachments-empty d-flex align-items-center justify-content-center rounded text-secondary small user-select-none'
        >
            No Attachments
        </div>
        <div
            v-else
            class='d-flex flex-wrap gap-2 pb-1'
        >
            <div
                v-for='file of files'
                :key='file.hash'
                class='attachment-thumb cloudtak-hover position-relative rounded overflow-hidden flex-shrink-0'
                :title='file.name'
            >
                <!-- TAK.NZ: a photo that is not sent yet is shown from this device. AuthImage only requests from the server -->
                <img
                    v-if='isImage(file) && previews.has(file.hash)'
                    class='w-100 h-100 cursor-pointer'
                    style='object-fit: cover;'
                    :src='previews.get(file.hash)'
                    :alt='file.name'
                    @click='attachmentPane(file)'
                >
                <AuthImage
                    v-else-if='isImage(file)'
                    class='w-100 h-100 cursor-pointer'
                    style='object-fit: cover;'
                    :src='downloadAssetUrl(file)'
                    :alt='file.name'
                    @click='attachmentPane(file)'
                />
                <div
                    v-else
                    class='w-100 h-100 d-flex align-items-center justify-content-center cursor-pointer'
                    @click='downloadAsset(file)'
                >
                    <IconFile
                        :size='24'
                        stroke='1.5'
                        class='text-secondary'
                    />
                </div>

                <div class='attachment-thumb__tools cloudtak-hover-hidden position-absolute top-0 end-0 d-flex align-items-center rounded'>
                    <TablerDelete
                        v-if='canRemove'
                        displaytype='icon'
                        title='Remove Attachment'
                        :size='16'
                        @delete='deleteAttachment(file)'
                    />
                    <TablerIconButton
                        title='Download Attachment'
                        @click='downloadAsset(file)'
                    >
                        <IconDownload
                            :size='16'
                            stroke='1.5'
                        />
                    </TablerIconButton>
                </div>

                <span
                    class='attachment-thumb__name position-absolute bottom-0 start-0 end-0 text-truncate'
                    v-text='file.name'
                />
            </div>
        </div>
        <div
            v-if='!loading && !error && missing > 0'
            class='small text-secondary pt-2'
            data-testid='attachments-missing'
        >
            {{ missing === 1 ? '1 file is' : `${missing} files are` }} not on the server yet. Looking again.
        </div>
        <!-- TAK.NZ: photos and files of this marker that are not on the server yet (TAK-NZ/CloudTAK#355) -->
        <div
            v-if='!loading && waiting.length'
            class='d-flex flex-column gap-2 pt-2'
            data-testid='attachments-waiting'
        >
            <UploadStatusRow
                v-for='row of waiting'
                :key='row.id'
                :upload='row'
            />
        </div>
    </PropertySection>
</template>

<script setup lang="ts">
import { ref, reactive, computed, onMounted, onUnmounted, watch } from 'vue';
import { server, std, stdurl } from '../../std.ts';
import { useFloatStore } from '../../stores/float.ts';
import Upload from '../../components/util/Upload.vue';
import UploadStatusRow from '../../components/CloudTAK/UploadStatusRow.vue';
import UploadOutbox from '../../base/upload-outbox.ts';
import { db } from '../../database.ts';
import { useMapStore } from '../../stores/map.ts';
import { useUploads } from '../../utils/use-uploads.ts';
import { isPendingUpload } from '../../utils/upload-queue.ts';
import PropertySection from '../../components/CloudTAK/util/PropertySection.vue';
import AuthImage from '../../components/CloudTAK/util/AuthImage.vue';
import Subscription from '../../base/subscription.ts';
import type { Attachment } from '../../types.ts';
import {
    IconFile,
    IconPlus,
    IconDownload,
} from '@tabler/icons-vue';

import {
    TablerButton,
    TablerIconButton,
    TablerInlineAlert,
    TablerLoading,
    TablerDelete,
} from '@tak-ps/vue-tabler'

const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'];

const props = withDefaults(defineProps<{
    modelValue: string[];
    subscription?: Subscription | null;
    /** Whether new attachments may be added - machine generated CoTs are read only */
    edit?: boolean;
}>(), {
    subscription: null,
    edit: false
});

const emit = defineEmits<{
    'update:modelValue': [value: string[]];
}>();

const floatStore = useFloatStore();
const mapStore = useMapStore();
const uploads = useUploads();
// Object URLs of photos that are on this device and not on the server yet
const previews = reactive(new Map<string, string>());
// The uploads of this marker that are not finished: they are listed with their state under the thumbnails
const waiting = computed(() => uploads.value.filter((row) => props.modelValue.includes(row.sha256) && row.state !== 'sent'));

const upload = ref(false);
const loading = ref(true);
const error = ref<Error | undefined>(undefined);
const files = ref<Attachment[]>([]);
// Hashes on the marker that the server does not have yet and this device is not sending: they are looked for again
const missing = computed(() => Math.max(0, props.modelValue.length - files.value.length));
let recheck: ReturnType<typeof setTimeout> | undefined;
const RECHECK_MS = 30_000;

watch(() => props.modelValue, async (newVal, oldVal) => {
    if (newVal.length === oldVal.length && newVal.every((h, i) => h === oldVal[i])) return;
    await refresh();
});

// TAK.NZ: a hash the server does not have yet is no reason to take it off the marker. Someone else's photo is on its way,
// and a marker that lost its hash here would never show it (TAK-NZ/CloudTAK#355). Only what the person added or removed is written back
let removed = false;
watch(files, () => {
    const newHashes = files.value.map(f => f.hash);
    const added = newHashes.some((hash) => !props.modelValue.includes(hash));
    if (!added && !removed) return;
    removed = false;
    emit('update:modelValue', newHashes);
}, {
    deep: true
});

onMounted(async () => {
    await refresh();
});
onUnmounted(() => {
    if (recheck) clearTimeout(recheck);
    for (const url of previews.values()) URL.revokeObjectURL(url);
    previews.clear();
});
// An upload that finished: the server has the file now, so the thumbnail comes from there
watch(() => waiting.value.length, (now, before) => {
    if (now < before) void refresh();
});

function isImage(file: Attachment): boolean {
    return IMAGE_EXTENSIONS.includes(file.ext.toLowerCase());
}

function attachmentPane(file: Attachment): void {
    floatStore.addAttachment(file);
}

// Mission attachments are removed from the mission itself (requires
// MISSION_WRITE); otherwise the hash is simply dropped from the marker
const canRemove = computed(() => {
    if (!props.subscription) return true;
    return !!props.subscription.role?.permissions.includes('MISSION_WRITE');
});

async function deleteAttachment(file: Attachment): Promise<void> {
    // A photo that is still on its way is not sent
    const queued = await db.upload.where('sha256').equals(file.hash).filter(isPendingUpload).first();
    if (queued) await mapStore.worker.sync.removeUpload(queued.id);
    if (props.subscription) {
        await props.subscription.contents.delete(file.hash);
    }

    removed = true;
    files.value = files.value.filter(f => f.hash !== file.hash);
}

/** Counts the requests for the list: only the answer to the latest one describes the marker */
let latest = 0;

async function refresh(): Promise<void> {
    loading.value = true;
    error.value = undefined;

    if (props.modelValue.length) {
        try {
            await fetchMetadata();
        } catch (err) {
            // Without a connection a marker whose photos are all still on this device can still show them
            const local = await notSentYet([]);
            if (local.length && local.length === props.modelValue.length) {
                files.value = local;
            } else {
                error.value = err instanceof Error ? err : new Error(String(err));
            }
        }
    } else {
        latest++;
        files.value = [];
    }

    loading.value = false;
    scheduleRecheck();
}

function scheduleRecheck(): void {
    if (recheck) clearTimeout(recheck);
    recheck = undefined;
    if (!missing.value || error.value) return;
    recheck = setTimeout(async () => {
        try {
            await fetchMetadata();
        } catch {
            // Without a connection it is looked for again
        }
        scheduleRecheck();
    }, RECHECK_MS);
}

function hasHash(val: unknown): val is { hash: string } {
    return (
        typeof val === 'object'
        && val !== null
        && 'hash' in val
        && typeof (val as { hash: unknown }).hash === 'string'
    );
}

async function uploadComplete(event: unknown): Promise<void> {
    if (!hasHash(event)) return;

    loading.value = true;
    upload.value = false;
    error.value = undefined;

    try {
        const res = await server.GET('/api/attachment', {
            params: {
                query: {
                    hash: event.hash
                }
            }
        });

        if (res.error) throw new Error(res.error.message);
        if (res.data) files.value.push(...res.data.items);
    } catch (err) {
        error.value = err instanceof Error ? err : new Error(String(err));
    }

    loading.value = false;
}

function uploadURL(): URL {
    const url = stdurl(`/api/attachment`);
    if (props.subscription?.meta?.guid) {
        url.searchParams.set('mission', props.subscription.meta.guid);
    }
    return url;
}

function downloadAssetUrl(file: Attachment): string {
    return stdurl(`/api/attachment/${file.hash}`).toString();
}

async function downloadAsset(file: Attachment): Promise<void> {
    const url = stdurl(`/api/attachment/${file.hash}`);
    url.searchParams.set('download', 'true');
    await std(url, { download: file.name });
}

async function fetchMetadata(): Promise<void> {
    const request = ++latest;
    const res = await server.GET('/api/attachment', {
        params: {
            query: {
                hash: props.modelValue
            }
        }
    });

    if (res.error) throw new Error(res.error.message);
    const found = res.data?.items ?? [];
    // The server has these now, so they are shown from there
    for (const file of found) {
        const url = previews.get(file.hash);
        if (url) URL.revokeObjectURL(url);
        previews.delete(file.hash);
    }
    const pending = await notSentYet(found);
    // An older answer would restore what has since been removed from the marker
    if (request !== latest) return;
    files.value = [...found, ...pending];
}

/**
 * Photos and files this marker lists that the server does not have yet, but this device is sending. Without them the
 * marker would lose its attachment while it waits, because the list below follows what the server returns
 */
async function notSentYet(found: Attachment[]): Promise<Attachment[]> {
    const have = new Set(found.map((file) => file.hash));
    const out: Attachment[] = [];
    for (const hash of props.modelValue) {
        if (have.has(hash)) continue;
        const row = await db.upload.where('sha256').equals(hash).filter((upload) => upload.state !== 'sent').first();
        if (!row) continue;
        out.push({
            hash,
            ext: row.name.includes('.') ? row.name.slice(row.name.lastIndexOf('.')) : '',
            name: row.name,
            size: row.size,
            created: new Date(row.created).toISOString(),
        });
        if (!previews.has(hash) && row.mime.startsWith('image/')) {
            previews.set(hash, URL.createObjectURL(await UploadOutbox.blob(row)));
        }
    }
    return out;
}
</script>

<style scoped>
.attachments-empty {
    height: 44px;
    border: 1px dashed var(--cloudtak-inset-border);
}

/* Square tile: the image fills it, the name is overlaid along the bottom
 * and the download/remove tools appear over the top corner on hover */
.attachment-thumb {
    width: 72px;
    height: 72px;
    background-color: var(--cloudtak-inset-bg);
    border: 1px solid var(--cloudtak-inset-border);
}

.attachment-thumb__name {
    padding: 2px 4px;
    font-size: 10px;
    line-height: 1.3;
    color: #fff;
    background: rgba(0, 0, 0, 0.55);
    pointer-events: none;
}

.attachment-thumb__tools {
    margin: 2px;
    background: var(--cloudtak-surface-bg);
    border: 1px solid var(--cloudtak-surface-border);
}
</style>
