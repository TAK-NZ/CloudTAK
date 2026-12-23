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
                Download {{ size }} on a constrained link?
            </div>
            <div class='text-secondary'>
                {{ label }} will use about {{ size }} of data. Data saver is on, so this may be slow or cost you data.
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
                Download now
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
// TAK.NZ: asked before a pack is downloaded while Data saver is on (TAK-NZ/CloudTAK#354). The download is always started
// by the person; this only shows what it costs and lets them leave it for Wi-Fi
import { TablerModal } from '@tak-ps/vue-tabler';
defineProps<{ label: string, size: string }>();
const emit = defineEmits<{
    close: [];
    /** Download over whatever link there is */
    now: [];
    /** Download, but only on Wi-Fi */
    wifi: [];
}>();
</script>
