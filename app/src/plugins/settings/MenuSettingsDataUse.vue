<template>
    <MenuTemplate name='Data Use'>
        <div class='col-12 d-flex flex-column gap-2 py-2'>
            <StandardItem :hover='false'>
                <div class='d-flex flex-column gap-2 px-3 py-3'>
                    <div class='d-flex align-items-center gap-3'>
                        <div
                            class='d-flex align-items-center justify-content-center rounded-circle bg-black bg-opacity-25 flex-shrink-0'
                            style='width: 40px; height: 40px;'
                        >
                            <IconAntennaBars3
                                :size='24'
                                stroke='1.5'
                            />
                        </div>
                        <div class='fw-bold text-white'>
                            Low-data mode
                        </div>
                    </div>
                    <TablerEnum
                        v-model='choice'
                        :options='LABELS'
                    />
                    <div
                        class='small'
                        :class='mapStore.isLowData ? "text-warning" : "text-secondary"'
                        data-testid='low-data-state'
                    >
                        {{ state }}
                    </div>
                    <div class='small text-secondary'>
                        Use this on a satellite, metered or weak connection. Your position is shared no more
                        often than every {{ LOW_DATA_MIN_POSITION_INTERVAL_MS / 1000 }} seconds, and stays on
                        other people's maps long enough to cover that. This setting is kept on this device only.
                    </div>
                </div>
            </StandardItem>
        </div>
    </MenuTemplate>
</template>
<script setup lang='ts'>
import { computed } from 'vue';
import { IconAntennaBars3 } from '@tabler/icons-vue';
import { TablerEnum } from '@tak-ps/vue-tabler';
import MenuTemplate from '../../components/CloudTAK/util/MenuTemplate.vue';
import StandardItem from '../../components/CloudTAK/util/StandardItem.vue';
import { useMapStore } from '../../stores/map.ts';
import { useDeviceStore } from '../../stores/device.ts';
import { LOW_DATA_MIN_POSITION_INTERVAL_MS } from '../../utils/low-data.ts';
import type { LowDataSetting } from '../../utils/low-data.ts';

const mapStore = useMapStore();
const deviceStore = useDeviceStore();

const LABELS = ['Automatic', 'Always on', 'Always off'];
const BY_LABEL: Record<string, LowDataSetting> = {
    'Automatic': 'auto',
    'Always on': 'always',
    'Always off': 'never',
};

const choice = computed<string>({
    get: () => Object.keys(BY_LABEL).find((l) => BY_LABEL[l] === deviceStore.network.lowDataSetting) ?? LABELS[0],
    set: (label) => deviceStore.network.setLowDataSetting(BY_LABEL[label] ?? 'auto'),
});

const state = computed(() => {
    if (mapStore.isLowData) return 'Low-data mode is on.';
    return deviceStore.network.lowDataSetting === 'auto'
        ? 'Low-data mode is off. It turns on by itself when the network is satellite, metered with Data Saver, or in Low Data Mode.'
        : 'Low-data mode is off.';
});
</script>
