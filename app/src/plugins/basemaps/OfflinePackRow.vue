<template>
    <StandardItem class='offline-pack-row d-flex align-items-center px-2 py-2 gap-3'>
        <div class='pack-icon d-flex align-items-center justify-content-center flex-shrink-0'>
            <IconMapPin
                :size='24'
                stroke='1'
            />
        </div>
        <div class='flex-grow-1 min-width-0'>
            <div class='d-flex align-items-baseline gap-2'>
                <span class='fw-semibold text-truncate'>{{ pack.label }}</span>
                <span class='text-secondary small text-nowrap'>{{ packBytes(pack.size) }}</span>
            </div>
            <div
                v-if='busy && busy.state === "downloading"'
                class='progress progress-sm my-1'
                role='progressbar'
                :aria-valuenow='Math.round(busy.progress * 100)'
                aria-valuemin='0'
                aria-valuemax='100'
            >
                <div
                    class='progress-bar'
                    :style='{ width: `${Math.round(busy.progress * 100)}%` }'
                />
            </div>
            <div
                class='small'
                :class='warn ? "text-warning" : "text-secondary"'
            >
                {{ detail }}
            </div>
        </div>
        <div class='d-flex align-items-center gap-2 flex-shrink-0'>
            <TablerIconButton
                v-if='busy && busy.state !== "failed"'
                title='Cancel download'
                @click='emit("cancel")'
            >
                <IconX
                    :size='24'
                    stroke='1'
                />
            </TablerIconButton>
            <template v-else-if='installed'>
                <TablerBadge
                    class='rounded-pill d-inline-flex align-items-center gap-1'
                    background-color='#206bc4'
                    border-color='#206bc4'
                    text-color='#fff'
                >
                    <IconDeviceMobileDown
                        :size='14'
                        stroke='1.75'
                    />
                    Offline
                </TablerBadge>
                <TablerIconButton
                    v-if='updateAvailable'
                    :title='`Update ${pack.label}`'
                    @click='emit("update")'
                >
                    <IconRefresh
                        :size='24'
                        stroke='1'
                        class='text-warning'
                    />
                </TablerIconButton>
                <TablerDelete
                    displaytype='icon'
                    @delete='emit("remove")'
                />
            </template>
            <TablerIconButton
                v-else
                :title='busy ? "Try again" : `Download ${pack.label}`'
                @click='emit("download")'
            >
                <IconDownload
                    :size='24'
                    stroke='1'
                />
            </TablerIconButton>
        </div>
    </StandardItem>
</template>

<script setup lang='ts'>
import { computed } from 'vue';
import { TablerBadge, TablerDelete, TablerIconButton } from '@tak-ps/vue-tabler';
import { IconDeviceMobileDown, IconDownload, IconMapPin, IconRefresh, IconX } from '@tabler/icons-vue';
import StandardItem from '../../components/CloudTAK/util/StandardItem.vue';
import { isNewer, packBytes } from '../../utils/offline-packs.ts';
import type { OfflinePack } from '../../utils/offline-packs.ts';
import type { PackProgress } from '../../stores/modules/offline-packs.ts';
import { formatDuration, monthYear } from './offline-screen.ts';

const props = defineProps<{
    pack: OfflinePack;
    installed: boolean;
    /** Source date of the pack on the device. The catalog's date is newer when an update is published */
    installedDate?: string | null;
    /** The download in flight, or the one that failed */
    busy?: PackProgress;
    /** From the speed so far, for a download in flight */
    secondsLeft?: number;
    /** Bytes per second of a slow link, to show how long this pack would take */
    slowRate?: number;
    /** What a download that has not started yet is waiting for, for example "Waiting for Wi-Fi" */
    waitingText: string;
}>();

const emit = defineEmits<{
    (e: 'download' | 'cancel' | 'remove' | 'update'): void;
}>();

const updateAvailable = computed(() => props.installed && isNewer(props.pack.source_date, props.installedDate ?? null));

const warn = computed(() => props.busy?.state === 'failed' || updateAvailable.value || (!props.installed && !props.busy && props.slowRate !== undefined));

const detail = computed(() => {
    const { pack, busy } = props;
    if (busy?.state === 'failed') return busy.message || 'The download failed';
    if (busy?.state === 'verifying') return `Checking the file, ${Math.round(busy.progress * 100)}%`;
    if (busy) {
        if (busy.waiting) return props.waitingText;
        const parts = [`${packBytes(busy.progress * pack.size)} of ${packBytes(pack.size)}`];
        if (busy.speed) parts.push(`${packBytes(busy.speed)}/s`);
        if (props.secondsLeft !== undefined) parts.push(`about ${formatDuration(props.secondsLeft)} left`);
        const line = parts.join(', ');
        return busy.note ? `${line}. ${busy.note}` : line;
    }
    if (props.installed) {
        const installed = `Installed ${monthYear(props.installedDate ?? pack.source_date)}`;
        return updateAvailable.value ? `${installed}. Update from ${monthYear(pack.source_date)} available` : installed;
    }
    if (props.slowRate !== undefined) return `about ${formatDuration(pack.size / props.slowRate)} on this link`;
    return `Zoom ${pack.minzoom} to ${pack.maxzoom}`;
});
</script>

<style scoped>
.min-width-0 {
    min-width: 0;
}

.pack-icon {
    width: 40px;
    height: 40px;
    border-radius: 50%;
    border: 1px solid var(--tblr-border-color);
}
</style>
