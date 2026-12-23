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
                            Data saver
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
            <StandardItem
                v-if='showDeferred'
                :hover='false'
                data-testid='deferred-card'
            >
                <div class='d-flex flex-column gap-2 px-3 py-3'>
                    <div class='d-flex align-items-center gap-3'>
                        <div
                            class='d-flex align-items-center justify-content-center rounded-circle bg-black bg-opacity-25 flex-shrink-0'
                            style='width: 40px; height: 40px;'
                        >
                            <IconCheck
                                v-if='!waiting && !deferred.running'
                                :size='22'
                                stroke='1.5'
                                class='text-green'
                            />
                            <IconDownload
                                v-else
                                :size='22'
                                stroke='1.5'
                            />
                        </div>
                        <div>
                            <div class='fw-bold text-white'>
                                {{ deferred.running ? 'Updating' : waiting ? 'Waiting for a better link' : 'Up to date' }}
                            </div>
                            <div
                                v-if='!waiting && !deferred.running'
                                class='small text-secondary'
                                data-testid='deferred-done'
                            >
                                {{ doneText }}
                            </div>
                        </div>
                    </div>
                    <div
                        v-if='waiting && !deferred.running'
                        class='small text-secondary'
                    >
                        Held back while Data saver is on, so they do not use your data.
                    </div>
                    <div>
                        <div class='d-flex justify-content-between small py-1'>
                            <span>Icon sets</span>
                            <span
                                class='text-secondary'
                                data-testid='deferred-iconsets'
                            >{{ iconsetText }}</span>
                        </div>
                        <div
                            v-if='deferred.running && deferred.total > 0'
                            class='progress mb-1'
                            style='height: 6px;'
                        >
                            <div
                                class='progress-bar'
                                :style='{ width: `${Math.round(100 * (deferred.total - deferred.iconsets) / deferred.total)}%` }'
                            />
                        </div>
                        <div class='d-flex justify-content-between small py-1'>
                            <span>Map symbols (sprites)</span>
                            <span
                                class='text-secondary'
                                data-testid='deferred-sprites'
                            >{{ spriteText }}</span>
                        </div>
                        <div class='d-flex justify-content-between small py-1'>
                            <span>Mission templates</span>
                            <span class='text-secondary'>Not held back</span>
                        </div>
                        <div class='d-flex justify-content-between small py-1'>
                            <span>Offline maps</span>
                            <span class='text-secondary'>Only when you start one</span>
                        </div>
                    </div>
                    <div
                        v-if='deferred.error'
                        class='small text-danger'
                        data-testid='deferred-error'
                    >
                        Could not update everything: {{ deferred.error }}
                    </div>
                    <button
                        v-if='waiting || deferred.running'
                        type='button'
                        class='btn btn-primary w-100'
                        data-testid='update-now'
                        :disabled='deferred.running || !mapStore.isOnline'
                        @click='updateNow'
                    >
                        <IconDownload
                            :size='18'
                            stroke='1.5'
                            class='me-1'
                        />
                        {{ deferred.running ? 'Updating…' : 'Update now' }}
                    </button>
                    <div
                        v-if='waiting && !deferred.running'
                        class='small text-secondary'
                    >
                        Updates by itself when Data saver turns off. Missing icons are still fetched one at a time as they appear on the map.
                    </div>
                </div>
            </StandardItem>
        </div>
    </MenuTemplate>
</template>
<script setup lang='ts'>
import { computed } from 'vue';
import { IconAntennaBars3, IconCheck, IconDownload } from '@tabler/icons-vue';
import { TablerEnum } from '@tak-ps/vue-tabler';
import MenuTemplate from '../../components/CloudTAK/util/MenuTemplate.vue';
import StandardItem from '../../components/CloudTAK/util/StandardItem.vue';
import { useMapStore } from '../../stores/map.ts';
import { useDeviceStore } from '../../stores/device.ts';
import { useFormatTime } from '../../utils/time-settings.ts';
import { LOW_DATA_MIN_POSITION_INTERVAL_MS } from '../../utils/low-data.ts';
import { deferred, updateDeferredNow, waitingCount } from '../../stores/modules/deferred-downloads.ts';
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

// TAK.NZ: what Data saver is holding back (TAK-NZ/CloudTAK#354)
const fmt = useFormatTime();
const waiting = computed(() => waitingCount() > 0);
const showDeferred = computed(() => mapStore.isLowData || waiting.value || deferred.running || deferred.lastUpdated !== null);
const iconsetText = computed(() => {
    if (deferred.running && deferred.total > 0) return `${deferred.total - deferred.iconsets} of ${deferred.total}`;
    return deferred.iconsets > 0 ? `${deferred.iconsets} waiting` : 'Up to date';
});
const spriteText = computed(() => {
    if (deferred.running && deferred.sprites > 0) return 'Updating';
    return deferred.sprites > 0 ? 'Refresh waiting' : 'Up to date';
});
const doneText = computed(() => deferred.lastUpdated
    ? `Last updated ${fmt(deferred.lastUpdated, 'time')}. Nothing is waiting.`
    : 'Nothing is waiting.');
async function updateNow(): Promise<void> {
    await updateDeferredNow();
}
const state = computed(() => {
    if (mapStore.isLowData) return 'Data saver is on.';
    return deviceStore.network.lowDataSetting === 'auto'
        ? 'Data saver is off. It turns on by itself when the network is satellite, metered with Data Saver, or in Low Data Mode.'
        : 'Data saver is off.';
});
</script>
