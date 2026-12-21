<template>
    <TablerModal size='lg'>
        <div class='modal-status bg-blue' />
        <button
            type='button'
            class='btn-close'
            aria-label='Close'
            @click='emit("close")'
        />
        <div class='modal-header user-select-none'>
            <IconCloudDownload
                :size='32'
                stroke='1'
                class='me-2'
            />
            <div class='d-flex flex-column'>
                <div class='strong'>
                    Add Offline Pack
                </div>
                <div class='small text-white-50'>
                    Hosted tilesets
                </div>
            </div>
        </div>
        <div class='modal-body'>
            <TablerLoading v-if='loading' />
            <template v-else>
                <TablerInput
                    v-model='filter'
                    icon='search'
                    placeholder='Filter tilesets'
                    class='mb-2'
                />
                <TablerNone
                    v-if='!names.length'
                    :create='false'
                    label='No Hosted Tilesets To Add'
                />
                <div
                    v-else
                    class='d-flex flex-column gap-2 mb-3 tileset-list'
                >
                    <StandardItem
                        v-for='name in names'
                        :key='name'
                        class='d-flex align-items-center gap-3 px-3 py-2'
                        :class='{ "bg-blue": selected.has(name) }'
                        @click='toggle(name)'
                    >
                        <IconDatabase
                            :size='24'
                            stroke='1'
                        />
                        <span class='fw-semibold'>{{ name }}</span>
                    </StandardItem>
                </div>

                <div
                    v-if='selected.size'
                    class='card card-body mb-3'
                >
                    <div class='subheader mb-2'>
                        Read from {{ selected.size === 1 ? 'the file' : `${selected.size} files` }}
                    </div>
                    <TablerLoading
                        v-if='reading'
                        :inline='true'
                    />
                    <div
                        v-else-if='single'
                        class='row g-2 small'
                    >
                        <div class='col-6'>
                            <span class='text-secondary'>Area</span><br>{{ single.bounds.join(', ') }}
                        </div>
                        <div class='col-6'>
                            <span class='text-secondary'>Tiles</span><br>{{ single.tile_type }}
                        </div>
                        <div class='col-6'>
                            <span class='text-secondary'>Zoom</span><br>{{ single.minzoom }} to {{ single.maxzoom }}
                        </div>
                        <div class='col-6'>
                            <span class='text-secondary'>Size</span><br>
                            <TablerBytes :bytes='single.size' />
                        </div>
                        <div class='col-6'>
                            <span class='text-secondary'>Source date</span><br>{{ single.source_date ?? 'unknown' }}
                        </div>
                        <div class='col-6'>
                            <span class='text-secondary'>Vector layers</span><br>{{ single.layers.length ? `${single.layers.length} layers` : 'none' }}
                        </div>
                    </div>
                    <div
                        v-else
                        class='small'
                    >
                        {{ infos.length }} packs, <TablerBytes :bytes='total' /> in all. Zoom {{ zooms }}. Source date {{ dates }}.
                    </div>
                </div>

                <TablerInlineAlert
                    v-if='failure'
                    class='mb-3'
                    severity='danger'
                    title='A file could not be read'
                    :description='failure'
                />
                <TablerInlineAlert
                    v-else-if='issues.length'
                    class='mb-3'
                    severity='danger'
                    title='These do not fit the other packs'
                    :description='issueText'
                />

                <div
                    v-if='selected.size'
                    class='row g-3'
                >
                    <div
                        v-if='selected.size === 1'
                        class='col-8'
                    >
                        <TablerInput
                            v-model='label'
                            label='Label'
                            :placeholder='suggested'
                        />
                    </div>
                    <div :class='selected.size === 1 ? "col-4" : "col-12"'>
                        <TablerInput
                            v-model='group'
                            label='Group'
                            placeholder='Optional, for example Regions'
                        />
                    </div>
                </div>
            </template>
        </div>
        <div class='modal-footer'>
            <button
                type='button'
                class='btn btn-link link-secondary'
                @click='emit("close")'
            >
                Cancel
            </button>
            <button
                type='button'
                class='btn btn-primary ms-auto'
                :disabled='!canAdd'
                @click='add'
            >
                {{ selected.size > 1 ? `Add ${selected.size} Packs` : 'Add Pack' }}
            </button>
        </div>
    </TablerModal>
</template>
<script setup lang='ts'>
import { computed, onMounted, ref, watch } from 'vue';
import { TablerBytes, TablerInlineAlert, TablerInput, TablerLoading, TablerModal, TablerNone } from '@tak-ps/vue-tabler';
import { IconCloudDownload, IconDatabase } from '@tabler/icons-vue';
import StandardItem from '../../components/CloudTAK/util/StandardItem.vue';
import { getRuntimeToken, getTiles } from '../../std.ts';
import { commonPrefix, defaultLabel, packIssues, readTileset } from '../../utils/offline-packs.ts';
import type { OfflinePack } from '../../utils/offline-packs.ts';

const props = defineProps<{ existing: Array<OfflinePack> }>();
const emit = defineEmits<{
    close: [];
    add: [packs: Array<OfflinePack>];
}>();

const loading = ref(true);
const reading = ref(false);
const filter = ref('');
const all = ref<Array<string>>([]);
const selected = ref<Set<string>>(new Set());
const known = ref<Map<string, OfflinePack | Error>>(new Map());
const label = ref('');
const group = ref('');

const names = computed(() => all.value
    .filter((name) => !props.existing.some((pack) => pack.tileset === name))
    .filter((name) => name.toLowerCase().includes(filter.value.trim().toLowerCase())));

const chosen = computed(() => [...selected.value]);
const infos = computed(() => chosen.value
    .map((name) => known.value.get(name))
    .filter((info): info is OfflinePack => !!info && !(info instanceof Error)));
const failure = computed(() => {
    const failed = chosen.value.find((name) => known.value.get(name) instanceof Error);
    return failed ? (known.value.get(failed) as Error).message : '';
});
const single = computed(() => selected.value.size === 1 ? infos.value[0] : undefined);
const total = computed(() => infos.value.reduce((sum, info) => sum + info.size, 0));
const zooms = computed(() => [...new Set(infos.value.map((info) => `${info.minzoom} to ${info.maxzoom}`))].join(' and '));
const dates = computed(() => [...new Set(infos.value.map((info) => info.source_date ?? 'unknown'))].join(' and '));
// Words every name starts with, counting the packs already there, so "linz-vector-otago" is suggested as "Otago"
const prefix = computed(() => commonPrefix([...props.existing.map((pack) => pack.tileset), ...chosen.value]));
const suggested = computed(() => single.value ? defaultLabel(single.value.tileset, prefix.value) : '');

// The existing packs first, so a new pack is always compared with what is already there
const issues = computed(() => {
    const present = props.existing.filter((pack) => pack.available);
    return packIssues([...present, ...infos.value]).filter((issue) => selected.value.has(issue.tileset));
});
const issueText = computed(() => issues.value.slice(0, 3).map((issue) => `${issue.tileset}: ${issue.message}`).join('. '));
const canAdd = computed(() => selected.value.size > 0
    && !reading.value
    && !failure.value
    && infos.value.length === selected.value.size
    && !issues.value.length);

async function toggle(name: string): Promise<void> {
    const next = new Set(selected.value);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    selected.value = next;
}

// Tilesets being read now. A pick made while earlier reads are still running must neither read the same file again nor
// end the reading state early
const inflight = new Set<string>();
watch(selected, (now) => {
    for (const name of [...now].filter((name) => !known.value.has(name) && !inflight.has(name))) {
        inflight.add(name);
        reading.value = true;
        readTileset(name)
            .catch((err: unknown) => err instanceof Error ? err : new Error(String(err)))
            .then((result) => {
                // A new map each time, taken now: a read that finished meanwhile has already replaced it
                known.value = new Map(known.value).set(name, result);
                inflight.delete(name);
                reading.value = inflight.size > 0;
            });
    }
});
function add(): void {
    const one = selected.value.size === 1;
    emit('add', infos.value.map((info) => ({
        ...info,
        label: one && label.value.trim() ? label.value.trim() : defaultLabel(info.tileset, prefix.value),
        group: group.value.trim(),
    })));
}

onMounted(async () => {
    try {
        const tiles = await getTiles();
        const res = await tiles.GET('/tiles/public', {
            params: { query: { token: await getRuntimeToken() ?? '' } },
        });
        if (res.error) throw new Error(res.error.message);
        all.value = res.data.items
            .map((item) => item.name.replace(/^public\//, '').replace(/\.pmtiles$/, ''))
            .sort();
    } finally {
        loading.value = false;
    }
});
</script>
<style scoped>
.tileset-list {
    max-height: 18rem;
    overflow-y: auto;
}
</style>
