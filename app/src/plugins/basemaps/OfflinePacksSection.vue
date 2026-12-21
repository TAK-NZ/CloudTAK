<template>
    <div class='col-12'>
        <div class='row g-2 my-2 border rounded'>
            <div class='col-12'>
                <label class='subheader'>
                    Offline Packs
                    <TablerBadge text-color='var(--tblr-body-color)'>
                        admin
                    </TablerBadge>
                </label>
            </div>
            <div
                v-if='loading'
                class='col-12'
            >
                <TablerLoading :inline='true' />
            </div>
            <template v-else>
                <div class='col-12'>
                    <TablerToggle
                        v-model='enabled'
                        label='Allow Offline Download'
                        description='Users can download the packs below to their device and the map reads them before the network. Only turn this on if the data licence allows storing tiles on devices.'
                    />
                </div>
                <template v-if='enabled || rows.length'>
                    <div
                        v-if='rows.length'
                        class='col-12 d-flex flex-column gap-2'
                    >
                        <div
                            v-for='(row, index) in shown'
                            :key='row.tileset'
                            class='border rounded px-2 py-1'
                        >
                            <div class='d-flex align-items-center'>
                                <div class='flex-grow-1 min-width-0'>
                                    <div class='fw-semibold'>
                                        {{ row.label }}
                                        <span
                                            v-if='row.group'
                                            class='badge bg-blue-lt ms-1'
                                        >{{ row.group }}</span>
                                    </div>
                                    <div class='small text-secondary text-truncate'>
                                        <IconDatabase
                                            :size='14'
                                            stroke='1'
                                        /> {{ row.tileset }}.pmtiles
                                    </div>
                                    <div
                                        v-if='row.available'
                                        class='small text-secondary'
                                    >
                                        {{ packSummary(row, bytes) }}
                                    </div>
                                    <div
                                        v-else
                                        class='small text-danger'
                                    >
                                        This hosted tileset no longer exists
                                    </div>
                                </div>
                                <TablerIconButton
                                    title='Edit Label'
                                    @click='editing = editing === row.tileset ? undefined : row.tileset'
                                >
                                    <IconPencil
                                        :size='20'
                                        stroke='1'
                                    />
                                </TablerIconButton>
                                <TablerIconButton
                                    title='Remove Pack'
                                    @click='remove(index)'
                                >
                                    <IconTrash
                                        :size='20'
                                        stroke='1'
                                    />
                                </TablerIconButton>
                            </div>
                            <div
                                v-if='editing === row.tileset'
                                class='row g-2 pb-2'
                            >
                                <div class='col-8'>
                                    <TablerInput
                                        v-model='row.label'
                                        label='Label'
                                    />
                                </div>
                                <div class='col-4'>
                                    <TablerInput
                                        v-model='row.group'
                                        label='Group'
                                    />
                                </div>
                            </div>
                        </div>
                        <div
                            v-if='rows.length > LIMIT'
                            class='small px-1'
                        >
                            <a
                                class='cursor-pointer'
                                @click.prevent='expanded = !expanded'
                            >{{ expanded ? 'Show fewer' : `Show all ${rows.length} packs` }}</a>
                        </div>
                    </div>
                    <div
                        v-if='issues.length'
                        class='col-12'
                    >
                        <TablerInlineAlert
                            severity='danger'
                            title='Packs do not fit together'
                            :description='issueText'
                        />
                    </div>
                    <div
                        v-else-if='available.length > 1'
                        class='col-12'
                    >
                        <TablerInlineAlert
                            severity='success'
                            title='Packs are consistent'
                            :description='consistentText'
                        />
                    </div>
                    <div class='col-12 pb-2'>
                        <button
                            type='button'
                            class='btn btn-outline-primary'
                            @click='adding = true'
                        >
                            <IconPlus
                                :size='20'
                                stroke='1'
                                class='me-1'
                            />Add Offline Pack
                        </button>
                        <span
                            v-if='dirty'
                            class='small text-secondary ms-2'
                        >Saved with the basemap</span>
                    </div>
                </template>
            </template>
        </div>
        <OfflinePackAddDialog
            v-if='adding'
            :existing='rows'
            @add='added'
            @close='adding = false'
        />
    </div>
</template>
<script setup lang='ts'>
import { computed, inject, onMounted, onUnmounted, ref } from 'vue';
import { TablerBadge, TablerInlineAlert, TablerInput, TablerIconButton, TablerLoading, TablerToggle } from '@tak-ps/vue-tabler';
import { IconDatabase, IconPencil, IconPlus, IconTrash } from '@tabler/icons-vue';
import OfflinePackAddDialog from './OfflinePackAddDialog.vue';
import { SAVE_HOOKS } from './offline-hooks.ts';
import { packIssues, packSummary, readOffline, writeOffline } from '../../utils/offline-packs.ts';
import type { OfflinePack } from '../../utils/offline-packs.ts';

const props = defineProps<{ basemapId: number }>();

// Packs listed before this many are shown, the rest behind a link
const LIMIT = 6;

const loading = ref(true);
const enabled = ref(false);
const rows = ref<Array<OfflinePack>>([]);
const original = ref('');
const adding = ref(false);
const editing = ref<string>();
const expanded = ref(false);

function draft() {
    return {
        enabled: enabled.value,
        packs: rows.value.map((row) => ({ tileset: row.tileset, label: row.label.trim(), group: row.group.trim() })),
    };
}

const dirty = computed(() => !loading.value && JSON.stringify(draft()) !== original.value);
const shown = computed(() => expanded.value ? rows.value : rows.value.slice(0, LIMIT));
const available = computed(() => rows.value.filter((row) => row.available));
const issues = computed(() => packIssues(available.value));
const issueText = computed(() => issues.value.slice(0, 3).map((issue) => `${issue.tileset}: ${issue.message}`).join('. '));
const consistentText = computed(() => {
    const [first] = available.value;
    return `All ${available.value.length} packs share the zoom range ${first.minzoom} to ${first.maxzoom} and the source date ${first.source_date ?? 'unknown'}, and carry the same vector layers.`;
});

function bytes(size: number): string {
    if (size >= 1e9) return `${(size / 1e9).toFixed(1)} GB`;
    return size >= 1e8 ? `${Math.round(size / 1e6)} MB` : `${(size / 1e6).toFixed(1)} MB`;
}

function remove(index: number): void {
    const row = shown.value[index];
    rows.value = rows.value.filter((item) => item.tileset !== row.tileset);
}

function added(packs: Array<OfflinePack>): void {
    rows.value = [...rows.value, ...packs];
    adding.value = false;
}

async function save(basemapId: number): Promise<void> {
    if (!dirty.value) return;
    const body = draft();
    await writeOffline(basemapId, body);
    original.value = JSON.stringify(body);
}

const hooks = inject(SAVE_HOOKS, null);
// Without an editor that provides the hooks nothing here would ever be saved, and the form would not say so
if (!hooks) console.error('The Offline Packs section is used outside an editor that saves it');
hooks?.add(save);
onUnmounted(() => hooks?.delete(save));

onMounted(async () => {
    try {
        const current = await readOffline(props.basemapId);
        enabled.value = current?.enabled ?? false;
        rows.value = current ? current.packs.map((pack) => ({ ...pack })) : [];
    } finally {
        original.value = JSON.stringify(draft());
        loading.value = false;
    }
});
</script>
