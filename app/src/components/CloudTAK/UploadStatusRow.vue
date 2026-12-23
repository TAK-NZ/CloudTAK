<template>
    <div
        class='d-flex flex-column gap-1'
        :data-testid='`upload-${upload.state}`'
    >
        <div
            class='small'
            :class='toneClass'
            data-testid='upload-text'
        >
            {{ line.text }}
        </div>
        <div
            v-if='upload.state === "sending"'
            class='progress'
            style='height: 5px;'
        >
            <div
                class='progress-bar'
                :style='{ width: `${percentOf(upload)}%` }'
            />
        </div>
        <div
            v-if='upload.state !== "sent"'
            class='d-flex gap-2 mt-1'
        >
            <button
                v-if='upload.state === "failed"'
                type='button'
                class='btn btn-sm btn-outline-secondary'
                data-testid='upload-retry'
                @click='retry'
            >
                Retry
            </button>
            <button
                v-else-if='upload.state === "held"'
                type='button'
                class='btn btn-sm btn-outline-primary'
                data-testid='upload-send-now'
                :disabled='!mapStore.isOnline'
                @click='retry'
            >
                Send now
            </button>
            <button
                v-else-if='upload.state === "waiting"'
                type='button'
                class='btn btn-sm btn-outline-primary'
                data-testid='upload-send-now'
                :disabled='!mapStore.isOnline'
                @click='sendNow'
            >
                Send now
            </button>
            <button
                type='button'
                class='btn btn-sm btn-outline-danger'
                data-testid='upload-remove'
                @click='remove'
            >
                {{ upload.kind === 'attachment' && upload.feature ? 'Remove photo' : 'Remove' }}
            </button>
        </div>
    </div>
</template>
<script setup lang='ts'>
// TAK.NZ: where a photo or file waiting to be sent has got to, and what can be done about it (TAK-NZ/CloudTAK#355)
import { computed } from 'vue';
import { useMapStore } from '../../stores/map.ts';
import { useFormatTime } from '../../utils/time-settings.ts';
import { describeUpload, percentOf } from '../../utils/upload-queue.ts';
import type { DBUpload } from '../../database.ts';

const props = defineProps<{ upload: DBUpload }>();
const mapStore = useMapStore();
const fmt = useFormatTime();

const line = computed(() => describeUpload(props.upload, (ms) => fmt(ms, 'time')));
const toneClass = computed(() => ({
    wait: 'text-warning',
    send: 'text-primary',
    done: 'text-green',
    fail: 'text-danger',
})[line.value.tone]);

function sendNow(): void {
    void mapStore.worker.sync.resumeUploads();
}

async function retry(): Promise<void> {
    await mapStore.worker.sync.retryUpload(props.upload.id);
}

/** A photo is also taken off its marker, which would otherwise show a photo that never arrives */
async function remove(): Promise<void> {
    const row = props.upload;
    await mapStore.worker.sync.removeUpload(row.id);
    if (row.kind !== 'attachment' || !row.feature) return;
    const cot = await mapStore.worker.db.get(row.feature);
    const hashes = cot?.properties.attachments;
    if (!cot || !Array.isArray(hashes) || !hashes.includes(row.sha256)) return;
    cot.properties.attachments = hashes.filter((hash: string) => hash !== row.sha256);
    await cot.update({});
}
</script>
