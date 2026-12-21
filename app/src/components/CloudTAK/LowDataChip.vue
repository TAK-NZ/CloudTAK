<template>
    <button
        v-if='mapStore.isLowData'
        type='button'
        class='low-data-chip'
        :title='title'
        :aria-label='`${title}. Open Data Use settings`'
        @click='router.push("/menu/settings/data-use")'
    >
        <IconSatellite
            v-if='mapStore.lowDataReason === "ultra"'
            :size='15'
            stroke='2'
        />
        <IconCellSignal2
            v-else
            :size='15'
            stroke='2'
        />
        Data saver
    </button>
</template>
<script setup lang='ts'>
// TAK.NZ: shows that the data saver is on and why (TAK-NZ/CloudTAK#354). The satellite icon only appears for the
// platform's ultra-constrained signal, which is not proof of a satellite, so the words stay ("Data saver", not "Low data", which reads as running out of data)
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { IconSatellite, IconCellSignal2 } from '@tabler/icons-vue';
import { useMapStore } from '../../stores/map.ts';
import { lowDataReasonText } from '../../utils/low-data.ts';
const router = useRouter();
const mapStore = useMapStore();
const title = computed(() => mapStore.lowDataReason
    ? `Data saver is on (${lowDataReasonText(mapStore.lowDataReason)}). Tap to change.`
    : 'Data saver is on. Tap to change.');
</script>
<style scoped>
.low-data-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 9px 3px 7px;
    border-radius: 999px;
    border: 1px solid #ffda6a;
    background: #fff3cd;
    color: #664d03;
    font: 600 11px/16px system-ui, sans-serif;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
    white-space: nowrap;
    cursor: pointer;
}
</style>
