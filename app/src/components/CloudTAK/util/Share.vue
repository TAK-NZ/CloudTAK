<template>
    <TablerModal
        size='lg'
    >
        <div class='modal-status bg-yellow' />
        <div class='modal-header'>
            <span class='modal-title'>Share Features</span>
            <div class='ms-auto btn-list'>
                <div class='d-flex align-items-center'>
                    <IconUsers
                        :size='20'
                        stroke='1'
                    /><span class='mx-2'>{{ selectedUsers.size }}</span>
                </div>
                <div class='d-flex align-items-center'>
                    <IconAffiliate
                        :size='20'
                        stroke='1'
                    /><span class='mx-2'>{{ selectedGroups.size }}</span>
                </div>
                <div class='d-flex align-items-center'>
                    <IconCloudPin
                        :size='20'
                        stroke='1'
                    /><span class='mx-2'>{{ selectedMissions.size }}</span>
                </div>
            </div>

            <button
                type='button'
                class='btn-close'
                aria-label='Close'
                @click='emit("close")'
            />
        </div>
        <div
            class='modal-body'
        >
            <div class='mx-2'>
                <TablerInput
                    v-model='filter'
                    icon='search'
                    label=''
                    placeholder='Filter...'
                />
            </div>
            <TablerPillGroup
                v-model='mode'
                :options='[
                    { value: "users", label: "Users" },
                    { value: "groups", label: "Channels" },
                    { value: "missions", label: "Data Syncs" }
                ]'
                :disabled='loading'
            >
                <template #option='{ option }'>
                    <span
                        v-if='option.value === "users"'
                        title='Users'
                    >
                        <IconUsers
                            :size='24'
                            stroke='1'
                        />
                    </span>
                    <span
                        v-else-if='option.value === "groups"'
                        title='Channels'
                    >
                        <IconAffiliate
                            :size='24'
                            stroke='1'
                        />
                    </span>
                    <span
                        v-else
                        title='Data Syncs'
                    >
                        <IconCloudPin
                            :size='24'
                            stroke='1'
                        />
                    </span>
                    <span class='ms-2'>{{ option.label }}</span>
                </template>
            </TablerPillGroup>

            <div
                class='col-12 overflow-auto'
                style='height: 50vh;'
            >
                <template v-if='mode === "users"'>
                    <TablerLoading
                        v-if='loading'
                    />
                    <TablerNone
                        v-else-if='!visibleContacts.length'
                        :create='false'
                    />
                    <template v-else>
                        <COTContact
                            v-for='a of visibleContacts'
                            :key='a.uid'
                            :contact='a'
                            :button-chat='false'
                            :button-zoom='false'
                            :fly-to-click='false'
                            :selected='selectedUsers.has(a)'
                            class='rounded'
                            @click='selectedUsers.has(a) ? selectedUsers.delete(a) : selectedUsers.add(a)'
                        />
                    </template>
                </template>
                <template v-else-if='mode === "groups"'>
                    <TablerLoading
                        v-if='loading'
                    />
                    <TablerNone
                        v-else-if='!Object.keys(visibleChannels).length'
                        :create='false'
                    />
                    <template v-else>
                        <div
                            v-for='ch in visibleChannels'
                            :key='ch.name'
                            class='col-lg-12 py-2 px-2 cloudtak-hover rounded cursor-pointer user-select-none'
                            @click='selectedGroups.has(ch) ? selectedGroups.delete(ch) : selectedGroups.add(ch)'
                        >
                            <IconAffiliate
                                v-if='!selectedGroups.has(ch)'
                                :size='24'
                                stroke='1'
                            />
                            <IconCheck
                                v-else
                                :size='24'
                                stroke='1'
                            />
                            <span
                                class='mx-2'
                                v-text='ch.name'
                            />
                        </div>
                    </template>
                </template>
                <template v-else-if='mode === "missions"'>
                    <TablerLoading
                        v-if='loading'
                    />
                    <TablerNone
                        v-else-if='!visibleMissions.length'
                        :create='false'
                    />
                    <template v-else>
                        <div
                            v-for='m in visibleMissions'
                            :key='m.name'
                            class='col-lg-12 py-2 px-2 cloudtak-hover rounded cursor-pointer user-select-none'
                            @click='selectedMissions.has(m) ? selectedMissions.delete(m) : selectedMissions.add(m)'
                        >
                            <IconCloudPin
                                v-if='!selectedMissions.has(m)'
                                :size='24'
                                stroke='1'
                            />
                            <IconCheck
                                v-else
                                :size='24'
                                stroke='1'
                            />
                            <span
                                class='mx-2'
                                v-text='m.name'
                            />
                        </div>
                    </template>
                </template>
            </div>
        </div>
        <div class='modal-footer'>
            <div class='row g-2 w-100'>
                <div :class='allowBroadcast ? "col-6" : "col-12"'>
                    <TablerButton
                        title='Share to Selected'
                        :disabled='(selectedUsers.size === 0 && selectedGroups.size === 0 && selectedMissions.size === 0) || loading'
                        class='w-100 btn-primary'
                        @click='share'
                    >
                        <IconShare2
                            :size='20'
                            stroke='1'
                            class='me-1'
                        />
                        <span>Share</span>
                    </TablerButton>
                </div>
                <div
                    v-if='allowBroadcast'
                    class='col-6'
                >
                    <TablerButton
                        title='Broadcast to All Users'
                        :disabled='loading'
                        class='w-100 btn-secondary'
                        @click='broadcast'
                    >
                        <IconBroadcast
                            :size='20'
                            stroke='1'
                            class='me-1'
                        />
                        <span>Broadcast To All Users</span>
                    </TablerButton>
                </div>
            </div>
        </div>
    </TablerModal>
</template>

<script setup lang='ts'>
import { ref, computed, watch, onMounted } from 'vue';
import type { Ref } from 'vue';
import { liveQuery } from '../../../database.ts';
import { useObservable } from '@vueuse/rxjs';
import { from } from 'rxjs';
import { OriginMode } from '../../../base/cot.ts';
import { v4 as randomUUID } from 'uuid';
import { server } from '../../../std.ts';
import Config from '../../../base/config.ts';
import ContactManager from '../../../base/contact.ts';
import {
    TablerNone,
    TablerInput,
    TablerModal,
    TablerLoading,
    TablerButton,
    TablerPillGroup,
} from '@tak-ps/vue-tabler';
import {
    IconUsers,
    IconCheck,
    IconBroadcast,
    IconAffiliate,
    IconCloudPin,
    IconShare2
} from '@tabler/icons-vue';
import Subscription from '../../../base/subscription.ts';
import type { Contact, ContactList, Feature, GroupChannel } from '../../../types.ts'
import COTContact from '../util/Contact.vue';
import { useMapStore } from '../../../stores/map.ts';

const mapStore = useMapStore();

const props = defineProps<{
    feats?: Feature[]
    basemaps?: number[],
}>();

const emit = defineEmits([
    'close',
    'done'
]);

const loading = ref(true);
const filter = ref('');
const mode = ref('users');

const selectedGroups = ref<Set<GroupChannel>>(new Set())
const selectedMissions = ref<Set<{
    name: string
    guid: string
}>>(new Set())
const selectedUsers = ref<Set<Contact>>(new Set())

const contacts: Ref<ContactList | undefined> = useObservable(
    from(liveQuery(async () => {
        return await ContactManager.list();
    }))
);
const channels = ref<Array<GroupChannel>>([]);
const missions = ref<Array<{
    name: string
    guid: string
}>>([]);

const visibleChannels = computed<Array<GroupChannel>>(() => {
    return channels.value.filter((channel) => {
        return channel.name.toLowerCase().includes(filter.value.toLowerCase());
    });
});

const visibleMissions = computed<Array<{
    name: string
    guid: string
}>>(() => {
    return missions.value.filter((mission) => {
        return mission.name.toLowerCase().includes(filter.value.toLowerCase());
    });
});

const visibleContacts = computed<ContactList>(() => {
    if (!contacts.value) return [];
    return contacts.value.filter((contact) => {
        return contact.callsign;
    }).filter((contact) => {
        return contact.callsign.toLowerCase().includes(filter.value.toLowerCase());
    })
});

onMounted(async () => {
    void fetchBroadcastSetting();
    await fetchChannelList();
    await fetchMissions();
});

watch(mode, () => {
    filter.value = '';
});

/** Feats often come from Vector Tiles which don't contain the full feature */
async function currentFeats(): Promise<Feature[]> {
    const feats = [];

    for (const f of props.feats || []) {
        if (f.properties.type === 'b-f-t-r') {
            // FileShare is manually generated and won't exist in CoT Store
            feats.push(f);
        } else {
            const cot = await mapStore.worker.db.get(f.properties.id || f.id, { mission: true })
            if (cot) feats.push(cot.as_feature());
        }
    }

    return feats;
}

async function share() {
    const feats = await currentFeats();

    loading.value = true;

    // CoTs with Attachments must always be send via a DataPackage
    if (
        feats.length === 1
        && !props.basemaps
        && (!feats[0].properties.attachments || feats[0].properties.attachments.length === 0)
    ) {
        if (selectedUsers.value.size > 0 || selectedGroups.value.size > 0) {
            const feat = JSON.parse(JSON.stringify(feats[0]));
            feat.properties.dest = [];

            for (const contact of selectedUsers.value) {
                feat.properties.dest.push({ uid: contact.uid });
            }

            for (const group of selectedGroups.value) {
                feat.properties.dest.push({ group: group.name });
            }

            if (feat.properties.dest.length > 0) {
                await mapStore.worker.conn.sendCOT(feat);
            }
        }

        if (selectedMissions.value.size > 0) {
            for (const mission of selectedMissions.value) {
                const feat = JSON.parse(JSON.stringify(feats[0]));

                await mapStore.worker.db.remove(feat.properties.id);

                // Missions should never share IDs
                const id = randomUUID();
                feat.id = id;
                feat.properties.uid = id;

                feat.origin = {
                    mode: OriginMode.MISSION,
                    mode_id: mission.guid
                }

                await mapStore.worker.db.add(feat, {
                    authored: true
                });
            }
        }
    } else {
        const destinations: Array<{ uid?: string, group?: string, mission?: string }> = [
            ...Array.from(selectedUsers.value).map((contact): { uid: string } => ({ uid: contact.uid })),
            ...Array.from(selectedGroups.value).map((group): { group: string } => ({ group: group.name })),
            ...Array.from(selectedMissions.value).map((mission): { mission: string } => ({ mission: mission.guid })),
        ];

        const { error } = await server.PUT('/api/marti/package', {
            body: {
                type: 'FeatureCollection',
                public: false,
                keywords: [],
                assets: [],
                destinations,
                basemaps: props.basemaps || [],
                features: feats.map((f) => {
                    f = JSON.parse(JSON.stringify(f));
                    return { id: f.properties.id || f.id, type: f.type, properties: f.properties, geometry: f.geometry }
                })
            }
        });

        if (error) throw new Error(error.message);

        // The package route does not add the features to the Data Sync's local store,
        // so pull them in from the server instead of waiting for them to be pushed
        // back over the live connection
        await refreshMissions(
            Array.from(selectedMissions.value).map((mission) => mission.guid),
            feats.map((f) => String(f.properties.id || f.id))
        );
    }

    loading.value = false;

    emit('done');
}

// TAK Server adds package CoTs to a Data Sync asynchronously
const REFRESH_DELAYS_MS = [0, 500, 1000, 2000];

/**
 * Refresh the features of Data Syncs that were just shared to until the shared
 * features are listed. Never throws - the share itself already succeeded.
 */
async function refreshMissions(guids: string[], ids: string[]): Promise<void> {
    for (const guid of guids) {
        try {
            const sub = await Subscription.from(guid, { subscribed: true });
            if (!sub) continue;

            for (const delay of REFRESH_DELAYS_MS) {
                if (delay) await new Promise((resolve) => setTimeout(resolve, delay));

                await sub.feature.refresh();

                const listed = new Set((await sub.feature.list()).map((f) => String(f.id)));
                if (ids.every((id) => listed.has(id))) break;
            }
        } catch (err) {
            console.warn(`Failed to refresh Data Sync ${guid} after sharing`, err);
        }
    }
}

// TAK.NZ: a deployment can leave out "Broadcast to All Users" (`cloudtak.enableBroadcastToAll` in cdk.json). The button
// stays hidden until the setting is known, so that it does not appear and then go away under a finger
const allowBroadcast = ref(false);

async function fetchBroadcastSetting(): Promise<void> {
    const key = 'share::broadcast';
    try {
        // The stored value shows the button at once and offline, but can be a day old: ask for the current one
        allowBroadcast.value = (await Config.peek([key]))[key] === true;
        const fresh = (await Config.refresh([key]))[key];
        if (fresh !== undefined) allowBroadcast.value = fresh === true;
    } catch (err) {
        console.warn('Failed to load the broadcast setting', err);
    }
}

async function broadcast() {
    const feats = await currentFeats();

    if (
        feats.length === 1
        && !props.basemaps
        && (!feats[0].properties.attachments || feats[0].properties.attachments.length === 0)
    ) {
        await mapStore.worker.conn.sendCOT(JSON.parse(JSON.stringify(feats[0])));
        emit('done');
    } else {
        const { error } = await server.PUT('/api/marti/package', {
            body: {
                type: 'FeatureCollection',
                public: false,
                keywords: [],
                assets: [],
                destinations: [],
                basemaps: props.basemaps || [],
                features: feats.map((f) => {
                    f = JSON.parse(JSON.stringify(f));

                    return {
                        id: f.properties.id || f.id,
                        type: f.type,
                        properties: f.properties,
                        geometry: f.geometry
                    }
                })
            }
        });

        if (error) throw new Error(error.message);
    }
}

async function fetchChannelList() {
    loading.value = true;

    channels.value = (await mapStore.worker.profile.loadChannels()).filter((channel) => {
        if (!channel.active) return false;
        if (!channel.direction.includes('IN')) return false;
        return true;
    });

    loading.value = false;
}

async function fetchMissions() {
    loading.value = true;

    missions.value = Array.from(await Subscription.localList({
        role: 'MISSION_SUBSCRIBER'
    }))

    loading.value = false;
}

</script>
