<template>
    <div class='card-body'>
        <TablerLoading
            v-if='preparing'
            desc='Saving the file on this device...'
        />
        <div
            v-else
            class='row'
        >
            <div
                class='col-12 d-flex justify-content-center mb-3'
                v-text='label'
            />
            <TablerInlineAlert
                v-if='problem'
                class='mb-3'
                severity='danger'
                title='This file cannot be sent'
                :description='problem'
            />
            <div class='col-12 d-flex justify-content-center'>
                <div class='btn-list'>
                    <button
                        class='btn btn-secondary'
                        @click='emit("cancel")'
                    >
                        Cancel
                    </button>
                    <button
                        class='btn btn-primary'
                        data-testid='pick'
                        @click='fileInput?.click()'
                    >
                        Upload
                    </button>
                </div>
            </div>
            <form>
                <input
                    ref='fileInput'
                    class='d-none'
                    type='file'
                    name='file'
                    data-testid='file'
                    @change='stage'
                    @cancel='emit("cancel")'
                >
            </form>
        </div>
        <UploadConfirmDialog
            v-if='asking'
            :name='asking.name'
            :size='asking.size'
            :seconds='seconds'
            @close='asking = undefined'
            @now='send(false)'
            @wifi='send(true)'
        />
    </div>
</template>
<script setup lang='ts'>
// TAK.NZ: a file picker that keeps the file on the device and sends it in the background (TAK-NZ/CloudTAK#355).
// It answers `done` once the file is safely queued, not when it has been sent: the Uploads list shows how it is going
import { ref } from 'vue';
import { TablerInlineAlert, TablerLoading } from '@tak-ps/vue-tabler';
import UploadConfirmDialog from './UploadConfirmDialog.vue';
import UploadOutbox from '../../base/upload-outbox.ts';
import { db } from '../../database.ts';
import type { DBUpload } from '../../database.ts';
import { useMapStore } from '../../stores/map.ts';
import { onUnmeteredLink } from '../../stores/modules/held-uploads.ts';
import { LARGE_UPLOAD_BYTES, MAX_UPLOAD_BYTES, UPLOAD_RATE_KEY, bytesText, estimateSeconds } from '../../utils/upload-queue.ts';

const props = withDefaults(defineProps<{
    kind: DBUpload['kind'];
    /** GUID of the Data Sync the file goes into */
    mission?: string;
    /** The Data Sync's own token */
    missionToken?: string;
    label?: string;
}>(), {
    mission: undefined,
    missionToken: undefined,
    label: 'Select a file to upload',
});

const emit = defineEmits<{
    cancel: [];
    done: [upload: DBUpload];
    error: [error: Error];
}>();

const mapStore = useMapStore();
const fileInput = ref<HTMLInputElement | null>(null);
const preparing = ref(false);
const problem = ref<string | undefined>();
const asking = ref<File | undefined>();
const seconds = ref<number | undefined>();

async function stage(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    problem.value = undefined;
    if (file.size > MAX_UPLOAD_BYTES) {
        problem.value = `${file.name} is ${bytesText(file.size)}. Files can be at most ${bytesText(MAX_UPLOAD_BYTES)}.`;
        return;
    }

    // A large file on a constrained link asks first, with what it costs
    if (mapStore.isLowData && file.size >= LARGE_UPLOAD_BYTES) {
        const rate = Number((await db.kv.get(UPLOAD_RATE_KEY))?.value);
        seconds.value = estimateSeconds(file.size, rate);
        asking.value = file;
        return;
    }
    await queue(file, false);
}

async function send(waitForWifi: boolean): Promise<void> {
    const file = asking.value;
    asking.value = undefined;
    if (file) await queue(file, waitForWifi);
}

async function queue(file: File, waitForWifi: boolean): Promise<void> {
    preparing.value = true;
    try {
        // Waiting for Wi-Fi on a device that is on Wi-Fi is not waiting
        const hold = waitForWifi && !(await onUnmeteredLink()) ? 'wifi' as const : undefined;
        const row = await UploadOutbox.enqueue(file, {
            kind: props.kind,
            name: file.name,
            mime: file.type,
            mission: props.mission,
            missionToken: props.missionToken,
            hold,
        });
        void mapStore.worker.sync.pushUploads();
        emit('done', row);
    } catch (err) {
        preparing.value = false;
        const error = err instanceof Error ? err : new Error(String(err));
        problem.value = error.message;
        emit('error', error);
    }
}
</script>
