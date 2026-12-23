<template>
    <MenuTemplate name='Offline Maps'>
        <template #buttons>
            <TablerRefreshButton
                :loading='loading'
                @click='load'
            />
        </template>

        <template #default>
            <TablerNone
                v-if='!supportsOfflinePacks()'
                label='Offline maps are available in the Android app'
                :create='false'
            />
            <TablerLoading v-else-if='loading && !items.length' />
            <TablerAlert
                v-else-if='error && !items.length'
                :err='error'
            />
            <TablerNone
                v-else-if='!items.length'
                label='No basemap offers offline maps'
                :create='false'
            />
            <div
                v-else
                class='col-12 px-2 py-2 d-flex flex-column gap-2'
            >
                <TablerAlert
                    v-if='error'
                    :err='error'
                    title='Could not reach the server. Showing what is on this device.'
                />

                <TablerAlert
                    v-if='deleteError'
                    :err='deleteError'
                    title='Could not delete the pack'
                />
                <div
                    v-if='lowData'
                    class='alert alert-warning mb-0'
                    data-testid='low-data-banner'
                >
                    <div>
                        <div class='fw-semibold'>
                            Data saver is on
                        </div>
                        This link is satellite or constrained. Large downloads are best left for Wi-Fi.
                    </div>
                </div>
                <div v-if='items.length > 1'>
                    <label
                        class='form-label'
                        for='offline-basemap'
                    >Basemap</label>
                    <select
                        id='offline-basemap'
                        v-model='selectedId'
                        class='form-select'
                    >
                        <option
                            v-for='item in items'
                            :key='item.id'
                            :value='item.id'
                        >
                            {{ item.name }}
                        </option>
                    </select>
                </div>
                <div
                    v-else
                    class='fw-semibold'
                >
                    {{ selected?.name }}
                </div>

                <div class='card'>
                    <div class='card-body d-flex flex-column gap-2 py-2'>
                        <TablerToggle
                            v-model='wifiOnly'
                            label='Download on Wi-Fi only'
                        />
                        <div class='small text-secondary'>
                            {{ linkLabel(link) }}. {{ storageText }}
                        </div>
                    </div>
                </div>

                <div class='card'>
                    <div class='card-body d-flex flex-column gap-2 py-2'>
                        <div class='d-flex align-items-center gap-2'>
                            <IconCloudOff
                                :size='20'
                                stroke='1.5'
                            />
                            <span class='fw-semibold'>Offline maps only</span>
                            <span
                                v-if='offlineOnlyActive'
                                class='badge bg-blue text-white ms-auto'
                            >Active now</span>
                        </div>
                        <div
                            class='btn-group w-100'
                            role='group'
                            aria-label='Offline maps only'
                        >
                            <button
                                v-for='option in onlyOptions'
                                :key='option.value'
                                type='button'
                                class='btn btn-sm'
                                :class='offlineOnlyMode === option.value ? "btn-primary" : "btn-outline-primary"'
                                :aria-pressed='offlineOnlyMode === option.value'
                                :disabled='!anyInstalled'
                                @click='setOfflineOnlyMode(option.value)'
                            >
                                {{ option.label }}
                            </button>
                        </div>
                        <div
                            class='small'
                            :class='offlineOnlyActive ? "text-primary" : "text-secondary"'
                        >
                            {{ offlineOnlyText }}
                        </div>
                    </div>
                </div>

                <template
                    v-for='section in sections'
                    :key='section.group'
                >
                    <div class='text-uppercase small text-secondary px-1 pt-2'>
                        {{ section.group }}
                    </div>
                    <template
                        v-for='row in section.rows'
                        :key='row.kind === "pack" ? row.pack.tileset : `covered-${row.by.tileset}`'
                    >
                        <OfflinePackRow
                            v-if='row.kind === "pack"'
                            :pack='row.pack'
                            :installed='installed.has(row.pack.tileset)'
                            :installed-date='installed.get(row.pack.tileset)?.source_date'
                            :busy='busyOf(row.pack)'
                            :seconds-left='secondsLeftOf(row.pack)'
                            :slow-rate='link.slowRate'
                            :waiting-text='waitingText'
                            @download='start(row.pack)'
                            @update='start(row.pack)'
                            @cancel='cancel(row.pack)'
                            @remove='remove(row.pack)'
                        />
                        <template v-else>
                            <StandardItem
                                class='d-flex align-items-center px-2 py-2 gap-3 cursor-pointer'
                                role='button'
                                tabindex='0'
                                @click='toggle(row.by.tileset)'
                                @keyup.enter='toggle(row.by.tileset)'
                            >
                                <component
                                    :is='open.has(row.by.tileset) ? IconChevronDown : IconChevronRight'
                                    :size='20'
                                    stroke='1'
                                />
                                <div class='flex-grow-1 min-width-0'>
                                    <div class='fw-semibold'>
                                        Covered by {{ row.by.label }} ({{ row.packs.length }})
                                    </div>
                                    <div
                                        v-if='!open.has(row.by.tileset)'
                                        class='small text-secondary text-truncate'
                                    >
                                        {{ row.packs.map((p) => p.label).join(', ') }}
                                    </div>
                                </div>
                                <IconCheck
                                    :size='20'
                                    stroke='1'
                                    class='text-secondary'
                                />
                            </StandardItem>
                            <template v-if='open.has(row.by.tileset)'>
                                <StandardItem
                                    v-for='covered in row.packs'
                                    :key='covered.tileset'
                                    class='d-flex align-items-center px-2 py-2 gap-3 opacity-50'
                                >
                                    <IconMapPin
                                        :size='24'
                                        stroke='1'
                                    />
                                    <div class='flex-grow-1 min-width-0'>
                                        <div class='d-flex align-items-baseline gap-2'>
                                            <span class='fw-semibold text-truncate'>{{ covered.label }}</span>
                                            <span class='text-secondary small text-nowrap'>{{ packBytes(covered.size) }}</span>
                                        </div>
                                        <div class='small text-secondary'>
                                            Included in {{ row.by.label }}
                                        </div>
                                    </div>
                                    <IconCheck
                                        :size='20'
                                        stroke='1'
                                        class='text-secondary'
                                    />
                                </StandardItem>
                            </template>
                        </template>
                    </template>
                </template>

                <div
                    v-if='link.slowRate !== undefined'
                    class='alert alert-warning mb-0'
                >
                    <div>
                        <div class='fw-semibold'>
                            Slow link
                        </div>
                        Times are for this link. Download the smaller regions you need before you leave coverage, and leave the islands for Wi-Fi.
                    </div>
                </div>
                <div class='alert alert-info mb-0'>
                    <div>
                        <div class='fw-semibold'>
                            Only downloaded areas work offline
                        </div>
                        Outside the areas you download, the basemap is blank while you have no connection.
                    </div>
                </div>
            </div>
            <OfflinePackConfirmDialog
                v-if='confirming'
                :label='confirming.label || confirming.tileset'
                :size='packBytes(confirming.size)'
                @close='confirming = undefined'
                @now='confirmed(false)'
                @wifi='confirmed(true)'
            />
        </template>
    </MenuTemplate>
</template>

<script setup lang='ts'>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { liveQuery } from 'dexie';
import type { Subscription } from 'dexie';
import { Network } from '@capawesome/capacitor-network';
import type { PluginListenerHandle } from '@capacitor/core';
import { TablerAlert, TablerLoading, TablerNone, TablerRefreshButton, TablerToggle } from '@tak-ps/vue-tabler';
import { IconCheck, IconChevronDown, IconChevronRight, IconCloudOff, IconMapPin } from '@tabler/icons-vue';
import MenuTemplate from '../../components/CloudTAK/util/MenuTemplate.vue';
import StandardItem from '../../components/CloudTAK/util/StandardItem.vue';
import OfflinePackRow from './OfflinePackRow.vue';
import OfflinePackConfirmDialog from './OfflinePackConfirmDialog.vue';
import { currentLowData, onLowDataState } from '../../utils/low-data-state.ts';
import { db } from '../../database.ts';
import type { DBOfflinePack } from '../../database.ts';
import OverlayManager from '../../base/overlay.ts';
import { packBytes, readCatalog } from '../../utils/offline-packs.ts';
import type { OfflineCatalogBasemap, OfflinePack } from '../../utils/offline-packs.ts';
import { packSlots, supportsOfflinePacks } from '../../utils/offline-pack-files.ts';
import { installOfflinePack, packDownloads, reconcileOfflinePacks, removeOfflinePack, syncPackBasemaps } from '../../stores/modules/offline-packs.ts';
import { offlineOnlyActive, offlineOnlyMode, setOfflineOnlyMode } from '../../stores/modules/offline-only.ts';
import type { OfflineOnlyMode } from '../../stores/modules/offline-only.ts';
import {
    arrange,
    canStartNow,
    catalogFromDevice,
    describeLink,
    installedBytes,
    linkLabel,
    secondsLeft,
    sortByName,
} from './offline-screen.ts';
import type { Link } from './offline-screen.ts';

const WIFI_ONLY_KEY = 'cloudtak-offline-packs-wifi-only';

const loading = ref(true);
const error = ref<Error | undefined>();
// A delete that did not finish, shown above the list
const deleteError = ref<Error | undefined>();
const items = ref<Array<OfflineCatalogBasemap>>([]);
const selectedId = ref<number | undefined>();
const rows = ref<Array<DBOfflinePack>>([]);
const open = ref(new Set<string>());
const now = ref(Date.now());
const link = ref<Link>({ kind: 'other' });
const wifiOnly = ref(readWifiOnly());

function readWifiOnly(): boolean {
    try {
        return globalThis.localStorage?.getItem(WIFI_ONLY_KEY) !== 'false';
    } catch {
        return true;
    }
}

// What a failed delete said belongs to the pack list it was shown on
watch(selectedId, () => { deleteError.value = undefined; });
watch(wifiOnly, (value) => {
    try {
        globalThis.localStorage?.setItem(WIFI_ONLY_KEY, String(value));
    } catch (err) {
        console.warn('Could not save the Wi-Fi only choice', err);
    }
});

const selected = computed(() => items.value.find((item) => item.id === selectedId.value));
const packs = computed(() => selected.value?.packs ?? []);
// The packs on the device that this basemap's tilesets are in, whichever basemap they were downloaded through
const mine = computed(() => {
    const tilesets = new Set(packs.value.map((pack) => pack.tileset));
    return rows.value.filter((row) => tilesets.has(row.tileset));
});
// The pack in use for each tileset: the newest source data, when an update is downloaded next to it
const installed = computed(() => {
    const found = new Map<string, DBOfflinePack>();
    for (const row of mine.value) {
        const had = found.get(row.tileset);
        if (row.state === 'complete' && (!had || (row.source_date ?? '') > (had.source_date ?? ''))) found.set(row.tileset, row);
    }
    return found;
});
const busyTilesets = computed(() => new Set(packs.value.filter((pack) => busyOf(pack)).map((pack) => pack.tileset)));
const sections = computed(() => arrange(packs.value, new Set(installed.value.keys()), busyTilesets.value));

const waitingText = computed(() => {
    if (link.value.kind === 'none') return 'Waiting for a connection';
    return wifiOnly.value && !canStartNow(link.value, true) ? 'Waiting for Wi-Fi' : 'Waiting for the network';
});

const usedBytes = computed(() => installedBytes(rows.value));

// Offline maps only works on the basemaps that have packs on the device, whichever basemap this screen is showing
const anyInstalled = computed(() => rows.value.some((row) => row.state === 'complete'));
const onlyOptions: ReadonlyArray<{ value: OfflineOnlyMode; label: string }> = [
    { value: 'off', label: 'Off' },
    { value: 'mobile', label: 'On mobile data' },
    { value: 'always', label: 'Always' },
];
const offlineOnlyText = computed(() => {
    if (!anyInstalled.value) return 'Download a pack first. This setting works on basemaps that have packs on this device.';
    if (offlineOnlyMode.value === 'off') return 'The basemap uses the network for what the packs on this device do not have.';
    if (offlineOnlyMode.value === 'always') return 'The basemap uses no data. Outside the areas you downloaded it is blank.';
    return offlineOnlyActive.value
        ? 'On mobile data now, so the basemap uses no data. Outside the areas you downloaded it is blank.'
        : 'Not active on Wi-Fi. It turns on by itself over mobile data or satellite.';
});
const storageText = computed(() => `${packBytes(usedBytes.value)} of offline maps on this device`);

function slotsOf(pack: OfflinePack): [string, string] {
    return packSlots(pack.tileset);
}

function busyOf(pack: OfflinePack) {
    for (const slot of slotsOf(pack)) {
        const found = packDownloads.get(slot);
        if (found) return found;
    }
    return undefined;
}

// What this screen first saw of each download, to work out its speed
const seen = new Map<string, { at: number; progress: number }>();

function secondsLeftOf(pack: OfflinePack): number | undefined {
    const busy = busyOf(pack);
    if (!busy || busy.state !== 'downloading' || busy.waiting) return undefined;
    // The speed the downloader has shown lately is steadier than the average since this screen was opened
    if (busy.speed && busy.speed > 0) return (1 - busy.progress) * pack.size / busy.speed;
    const from = slotsOf(pack).map((slot) => seen.get(slot)).find(Boolean);
    return from ? secondsLeft(busy.progress, from, now.value) : undefined;
}

function track(): void {
    for (const [id, entry] of packDownloads) {
        if (entry.state === 'downloading' && !entry.waiting) {
            if (!seen.has(id)) seen.set(id, { at: Date.now(), progress: entry.progress });
        } else {
            seen.delete(id);
        }
    }
    for (const id of [...seen.keys()]) if (!packDownloads.has(id)) seen.delete(id);
}

function toggle(tileset: string): void {
    const next = new Set(open.value);
    if (!next.delete(tileset)) next.add(tileset);
    open.value = next;
}

// TAK.NZ: Data saver is on (TAK-NZ/CloudTAK#354). A download then asks first, with its size
const lowData = ref(currentLowData());
const confirming = ref<OfflinePack | undefined>();
let stopLowData: (() => void) | undefined;
onMounted(() => { stopLowData = onLowDataState((on) => { lowData.value = on; }); });
onUnmounted(() => stopLowData?.());
function start(pack: OfflinePack): Promise<void> {
    if (lowData.value) {
        confirming.value = pack;
        return Promise.resolve();
    }
    return begin(pack, wifiOnly.value);
}
async function confirmed(onWifiOnly: boolean): Promise<void> {
    const pack = confirming.value;
    confirming.value = undefined;
    if (pack) await begin(pack, onWifiOnly);
}
async function begin(pack: OfflinePack, onWifiOnly: boolean): Promise<void> {
    if (!selected.value) return;
    try {
        // Every basemap that lists the tileset uses the file, so it is downloaded once
        const basemaps = items.value.filter((item) => item.packs.some((other) => other.tileset === pack.tileset)).map((item) => item.id);
        await installOfflinePack({ id: selected.value.id, name: selected.value.name, type: selected.value.type }, pack, { wifiOnly: onWifiOnly, basemaps });
    } catch (err) {
        // The download shows as failed on its row
        console.warn('Failed to start the offline pack download', err);
    }
}

/** Stop a download, and keep the pack that is in use */
async function cancel(pack: OfflinePack): Promise<void> {
    for (const slot of slotsOf(pack)) if (packDownloads.has(slot)) await removeOfflinePack(slot);
}

/** Delete the pack from the device, with any download of an update */
async function remove(pack: OfflinePack): Promise<void> {
    // Also a pack saved under the id it had before packs were shared between basemaps
    const ids = new Set([...slotsOf(pack), ...rows.value.filter((row) => row.tileset === pack.tileset).map((row) => row.id)]);
    // Every place is tried, so one that cannot be deleted does not leave the others behind
    const failed: Array<string> = [];
    deleteError.value = undefined;
    for (const id of ids) {
        if (!packDownloads.has(id) && !rows.value.some((row) => row.id === id)) continue;
        try {
            await removeOfflinePack(id);
        } catch (err) {
            console.warn('Failed to delete part of an offline pack', err);
            failed.push(err instanceof Error ? err.message : String(err));
        }
    }
    if (failed.length) deleteError.value = new Error(`${pack.label} is still partly on this device: ${[...new Set(failed)].join('; ')}`);
}

async function load(): Promise<void> {
    loading.value = true;
    error.value = undefined;
    deleteError.value = undefined;
    try {
        items.value = sortByName(await readCatalog());
        void syncPackBasemaps(items.value).catch((err) => console.warn('Failed to update which basemaps the offline packs serve', err));
    } catch (err) {
        error.value = err instanceof Error ? err : new Error(String(err));
        items.value = sortByName(catalogFromDevice(await db.offline_pack.toArray()));
    }
    if (!items.value.some((item) => item.id === selectedId.value)) {
        const current = OverlayManager.loaded.find((overlay) => overlay.mode === 'basemap')?.mode_id;
        selectedId.value = items.value.find((item) => String(item.id) === current)?.id ?? items.value[0]?.id;
    }
    loading.value = false;
}

async function readLink(status?: { connectionType: string; ultraConstrained: boolean | null }): Promise<void> {
    try {
        const current = status ?? await Network.getStatus();
        const connection = (navigator as Navigator & { connection?: { downlink?: number } }).connection;
        link.value = describeLink(current.connectionType, current.ultraConstrained, connection);
    } catch (err) {
        console.warn('Could not read the network status', err);
    }
}

let subscription: Subscription | undefined;
let listener: PluginListenerHandle | undefined;
let timer: ReturnType<typeof setInterval> | undefined;

onMounted(async () => {
    subscription = liveQuery(() => db.offline_pack.toArray()).subscribe({
        next: (list) => { rows.value = list; },
        error: (err) => console.warn('Failed to read the offline packs', err),
    });
    timer = setInterval(() => {
        now.value = Date.now();
        track();
    }, 2000);
    if (supportsOfflinePacks()) {
        void reconcileOfflinePacks().catch((err) => console.warn('Failed to settle offline packs', err));
        void readLink();
        listener = await Network.addListener('networkStatusChange', (status) => void readLink(status));
        await load();
    } else {
        loading.value = false;
    }
    track();
});

onUnmounted(() => {
    subscription?.unsubscribe();
    if (timer) clearInterval(timer);
    void listener?.remove();
});
</script>

<style scoped>
.min-width-0 {
    min-width: 0;
}
</style>
