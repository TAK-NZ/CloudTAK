<template>
    <TablerModal size='sm'>
        <div class='modal-status bg-warning' />
        <button
            type='button'
            class='btn-close'
            aria-label='Close'
            @click='emit("close")'
        />
        <div class='modal-body'>
            <div
                class='fw-bold mb-2'
                data-testid='confirm-title'
            >
                Send {{ sizeText }} on a constrained link?
            </div>
            <div class='text-secondary'>
                {{ name }} is {{ sizeText }}.
                <template v-if='seconds !== undefined'>
                    At the speed this link has shown that takes {{ durationText(seconds) }} and uses {{ sizeText }} of data.
                </template>
                <template v-else>
                    It will use {{ sizeText }} of data.
                </template>
                If the link drops it picks up where it stopped.
            </div>
        </div>
        <div class='modal-footer d-flex flex-wrap gap-2'>
            <button
                type='button'
                class='btn btn-link link-secondary'
                @click='emit("close")'
            >
                Cancel
            </button>
            <button
                type='button'
                class='btn btn-outline-secondary ms-auto'
                data-testid='confirm-now'
                @click='emit("now")'
            >
                Send now
            </button>
            <button
                type='button'
                class='btn btn-primary'
                data-testid='confirm-wifi'
                @click='emit("wifi")'
            >
                Wait for Wi-Fi
            </button>
        </div>
    </TablerModal>
</template>
<script setup lang='ts'>
// TAK.NZ: asked before a large file is sent over a constrained link (TAK-NZ/CloudTAK#355). It is always the person's own
// file; this only shows what it costs and lets them leave it for Wi-Fi
import { computed } from 'vue';
import { TablerModal } from '@tak-ps/vue-tabler';
import { bytesText, durationText } from '../../utils/upload-queue.ts';

const props = defineProps<{ name: string, size: number, seconds?: number }>();
const emit = defineEmits<{
    close: [];
    now: [];
    wifi: [];
}>();

const sizeText = computed(() => bytesText(props.size));
</script>
