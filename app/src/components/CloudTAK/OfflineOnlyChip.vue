<template>
    <button
        v-if='shown'
        type='button'
        class='offline-only-chip'
        title='Offline maps only is on, so the basemap uses no data. Outside the areas you downloaded it is blank. Tap to change.'
        aria-label='Offline maps only. Open Offline Maps settings'
        @click='router.push("/menu/basemaps/offline")'
    >
        <IconCloudOff
            :size='18'
            stroke='1.5'
        />
        Offline maps only
    </button>
</template>
<script setup lang='ts'>
// TAK.NZ: says why parts of the map are blank while Offline maps only is on (TAK-NZ/CloudTAK#318). It shows only while
// the basemap on the map is one that has packs on the device, because that is the only basemap the setting changes
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { IconCloudOff } from '@tabler/icons-vue';
import type { Subscription } from 'dexie';
import OverlayManager from '../../base/overlay.ts';
import { basemapsWithPacks } from '../../stores/modules/basemap-packs.ts';
import { offlineOnlyActive } from '../../stores/modules/offline-only.ts';

const router = useRouter();
// The basemap shown on the map, from the same live list the Basemaps menu follows
const basemapId = ref<number | undefined>();
let subscription: Subscription | undefined;

onMounted(() => {
    subscription = OverlayManager.liveList().subscribe({
        next: (items) => {
            const shown = items.find((overlay) => overlay.mode === 'basemap' && overlay.visible !== false && overlay.mode_id);
            basemapId.value = shown ? Number(shown.mode_id) : undefined;
        },
        error: (err) => console.warn('Could not follow the basemap', err),
    });
});

onUnmounted(() => subscription?.unsubscribe());

const shown = computed(() => offlineOnlyActive.value && basemapId.value !== undefined && basemapsWithPacks.value.has(basemapId.value));
</script>
<style scoped>
.offline-only-chip {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 8px 14px;
    border-radius: 10px;
    border: 1px solid var(--tblr-border-color, #d9dee8);
    background: var(--tblr-bg-surface, #fff);
    color: var(--tblr-body-color, #1a2332);
    font: 500 14px/20px system-ui, sans-serif;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
    white-space: nowrap;
    cursor: pointer;
}
</style>
