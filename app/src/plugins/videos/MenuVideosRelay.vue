<template>
    <MenuTemplate name='Relay Video'>
        <template #default>
            <div class='col-12 d-flex flex-column gap-3 px-2 py-3'>
                <TablerNone
                    v-if='!relay.supported'
                    label='Relaying drone video needs the Android or iOS app'
                    :create='false'
                />
                <template v-else-if='!relay.session'>
                    <TablerAlert
                        v-if='relay.error'
                        title='The relay is not running'
                        :err='new Error(relay.error)'
                        :advanced='false'
                    />

                    <div class='subheader'>
                        1. Drone controller
                    </div>
                    <button
                        type='button'
                        class='btn btn-outline-secondary w-100'
                        @click='scanning = true'
                    >
                        <IconQrcode
                            :size='20'
                            stroke='1'
                            class='me-2'
                        />
                        Scan the controller's QR code
                    </button>
                    <TablerInput
                        v-model='form.source'
                        label='Controller address'
                        placeholder='rtsp://192.168.1.10:8554/stream'
                    />

                    <div class='subheader pt-2'>
                        2. Video lease to send to
                    </div>
                    <TablerPillGroup
                        v-model='choice'
                        :options='[{ value: "new", label: "New lease" }, { value: "existing", label: "Existing lease" }]'
                    >
                        <template #option='{ option }'>
                            <span>{{ option.label }}</span>
                        </template>
                    </TablerPillGroup>

                    <template v-if='choice === "existing"'>
                        <TablerInput
                            v-model='leaseFilter'
                            icon='search'
                            placeholder='Lease Search'
                        />
                        <TablerLoading v-if='loadingLeases' />
                        <TablerAlert
                            v-else-if='leaseError'
                            :err='leaseError'
                        />
                        <TablerNone
                            v-else-if='!leases.length'
                            label='No lease you can send to'
                            :create='false'
                        />
                        <div
                            v-else
                            class='d-flex flex-column gap-2'
                            style='max-height: 40vh; overflow-y: auto;'
                        >
                            <StandardItem
                                v-for='item in leases'
                                :key='item.id'
                                class='d-flex align-items-center gap-3 p-2 cursor-pointer'
                                :class='{ "border border-blue": item.id === selected?.id }'
                                style='flex: none; height: auto;'
                                :aria-pressed='item.id === selected?.id'
                                @click='selected = item'
                            >
                                <div
                                    class='d-flex align-items-center justify-content-center rounded-circle bg-black bg-opacity-25'
                                    style='width: 3rem; height: 3rem; min-width: 3rem;'
                                >
                                    <IconDrone
                                        :size='24'
                                        stroke='1'
                                    />
                                </div>
                                <div class='d-flex flex-column text-truncate'>
                                    <div class='fw-bold text-truncate'>
                                        {{ item.name }}
                                    </div>
                                    <div
                                        class='small'
                                        :class='item.active ? "text-yellow" : "text-secondary"'
                                    >
                                        {{ describe(item) }}
                                    </div>
                                </div>
                                <IconCircleCheck
                                    v-if='item.id === selected?.id'
                                    :size='24'
                                    stroke='1.5'
                                    class='ms-auto text-blue flex-shrink-0'
                                />
                            </StandardItem>
                        </div>
                        <div class='text-secondary small'>
                            Lists leases you own, and shared leases of channels you can send to.
                        </div>
                        <TablerToggle
                            v-model='form.droneMarker'
                            label='Add drone to map'
                            :disabled='!selected?.channel'
                        />
                        <div class='text-secondary small mt-n2'>
                            <template v-if='selected?.channel'>
                                Shows the drone to {{ selected.channel }}, the lease's channel, from the stream's telemetry.
                                Turn this off if the controller already sends its own markers to TAK.
                            </template>
                            <template v-else>
                                {{ selected ? 'This lease has no channel to show the drone to.' : 'Choose a lease first.' }}
                            </template>
                        </div>
                    </template>

                    <template v-else>
                        <TablerInput
                            v-model='form.name'
                            label='Name'
                        />
                        <TablerEnum
                            v-model='form.duration'
                            label='Duration'
                            :options='Object.keys(DURATIONS)'
                        />
                        <div>
                            <label class='form-label'>Share with channel</label>
                            <div
                                v-if='ready'
                                style='max-height: 30vh; overflow-y: auto;'
                            >
                                <GroupSelect
                                    v-model='form.channels'
                                    :limit='1'
                                    direction='IN'
                                />
                            </div>
                        </div>
                        <TablerToggle
                            v-model='form.droneMarker'
                            label='Add drone to map'
                            :disabled='!form.channels.length'
                        />
                        <div class='text-secondary small mt-n2'>
                            <template v-if='form.channels.length'>
                                Shows the drone to {{ form.channels[0] }}, from the stream's telemetry. Turn this off if the
                                controller already sends its own markers to TAK.
                            </template>
                            <template v-else>
                                Choose a channel to put the drone on the map.
                            </template>
                        </div>
                        <TablerToggle
                            v-model='form.publish'
                            label='Show in Streams'
                            :disabled='!form.channels.length'
                        />
                        <TablerToggle
                            v-model='form.keep'
                            label='Keep lease after stopping'
                        />
                    </template>
                    <TablerToggle
                        v-model='form.showOnPosition'
                        label='Show on my position'
                    />
                    <div class='text-secondary small mt-n2'>
                        For a stream without telemetry. Anyone who sees your position can then watch.
                    </div>

                    <button
                        type='button'
                        class='btn btn-primary w-100'
                        :disabled='relay.starting || !form.source.trim() || (choice === "existing" && !selected)'
                        @click='start'
                    >
                        <IconBroadcast
                            :size='20'
                            stroke='1'
                            class='me-2'
                        />
                        Start Relay
                    </button>
                </template>

                <template v-else>
                    <div class='d-flex align-items-center gap-2'>
                        <span
                            class='badge text-white'
                            :class='live ? "bg-red" : "bg-yellow"'
                        >{{ badge }}</span>
                        <span class='text-secondary small ms-auto text-truncate'>{{ shownSource }}</span>
                    </div>

                    <div class='subheader'>
                        Sending to
                    </div>
                    <StandardItem
                        class='d-flex align-items-center gap-3 p-2 cursor-pointer'
                        style='flex: none; height: auto;'
                        @click='showLease = !!relay.lease'
                    >
                        <div
                            class='d-flex align-items-center justify-content-center rounded-circle bg-black bg-opacity-25'
                            style='width: 3rem; height: 3rem; min-width: 3rem;'
                        >
                            <IconDrone
                                :size='24'
                                stroke='1'
                            />
                        </div>
                        <div class='d-flex flex-column'>
                            <div class='fw-bold'>
                                {{ relay.session.name }}
                            </div>
                            <div class='small text-secondary'>
                                {{ relay.lease?.channel ? `Shared with ${relay.lease.channel} · ` : '' }}Stream details ›
                            </div>
                        </div>
                    </StandardItem>

                    <div
                        v-if='problem'
                        class='border border-yellow rounded px-3 py-2'
                    >
                        <div class='fw-bold'>
                            {{ problem.title }}
                        </div>
                        <ul class='small mb-1 ps-3 pt-1'>
                            <li
                                v-for='hint in problem.hints'
                                :key='hint'
                            >
                                {{ hint }}
                            </li>
                        </ul>
                        <div class='text-secondary small'>
                            The relay keeps trying.
                        </div>
                    </div>

                    <div class='border rounded'>
                        <div
                            v-for='row in rows'
                            :key='row.label'
                            class='d-flex align-items-center gap-2 px-3 py-2 border-bottom'
                        >
                            <IconCircleCheck
                                v-if='row.ok'
                                :size='22'
                                stroke='1.5'
                                class='text-green flex-shrink-0'
                            />
                            <IconAlertCircle
                                v-else
                                :size='22'
                                stroke='1.5'
                                class='text-yellow flex-shrink-0'
                            />
                            <span class='text-nowrap'>{{ row.label }}</span>
                            <span class='ms-auto text-secondary small text-end'>{{ row.value }}</span>
                        </div>
                    </div>
                    <div class='text-secondary small'>
                        {{ sent }} sent so far
                    </div>

                    <button
                        type='button'
                        class='btn btn-outline-secondary w-100'
                        :disabled='!relay.lease'
                        @click='relay.lease && floatStore.addLease(relay.lease)'
                    >
                        <IconPlayerPlay
                            :size='20'
                            stroke='1'
                            class='me-2'
                        />
                        Watch Stream (uses more data)
                    </button>
                    <button
                        type='button'
                        class='btn btn-danger w-100'
                        @click='relay.stop()'
                    >
                        <IconPlayerStop
                            :size='20'
                            stroke='1'
                            class='me-2'
                        />
                        Stop Relay
                    </button>
                    <div
                        v-if='relay.status.background === false'
                        class='text-yellow small'
                    >
                        Runs only while the app is open. Allow location access to keep it running with the screen locked.
                    </div>
                    <div
                        v-else
                        class='text-secondary small'
                    >
                        Keeps running with the screen locked. Pausing location sharing stops it.
                    </div>
                </template>
            </div>
        </template>
    </MenuTemplate>

    <QrScanner
        v-if='scanning'
        @scan='scanned'
        @close='scanning = false'
    />

    <!-- Read only: Edit and Delete would end or change the stream that is running -->
    <VideoLeaseModal
        v-if='showLease && relay.lease'
        :lease='relay.lease'
        read-only
        @close='showLease = false'
        @refresh='showLease = false'
    />
</template>

<script setup lang='ts'>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import MenuTemplate from '../../components/CloudTAK/util/MenuTemplate.vue';
import StandardItem from '../../components/CloudTAK/util/StandardItem.vue';
import GroupSelect from '../../components/util/GroupSelect.vue';
import GroupManager from '../../base/group.ts';
import QrScanner from '../../components/util/QrScanner.vue';
import VideoLeaseModal from './VideoLeaseModal.vue';
import { useVideoRelayStore } from '../../stores/video-relay.ts';
import type { RelayLease } from '../../stores/video-relay.ts';
import { useFormatTime } from '../../utils/time-settings.ts';
import { useFloatStore } from '../../stores/float.ts';
import { useMapStore } from '../../stores/map.ts';
import { isIOSPlatform } from '../../utils/capacitor.ts';
import {
    TablerAlert,
    TablerEnum,
    TablerInput,
    TablerLoading,
    TablerNone,
    TablerPillGroup,
    TablerToggle,
} from '@tak-ps/vue-tabler';
import {
    IconAlertCircle,
    IconBroadcast,
    IconCircleCheck,
    IconDrone,
    IconPlayerPlay,
    IconPlayerStop,
    IconQrcode,
} from '@tabler/icons-vue';

const DURATIONS: Record<string, number> = {
    '16 Hours': 16 * 60 * 60,
    '12 Hours': 12 * 60 * 60,
    '6 Hours': 6 * 60 * 60,
    '1 Hour': 60 * 60,
};

const relay = useVideoRelayStore();
const floatStore = useFloatStore();
const formatTime = useFormatTime();
const route = useRoute();

// "Relay a drone into this lease" on a lease opens this page with it
const wanted = Number(route.query.lease) || undefined;
const choice = ref<'new' | 'existing'>(wanted ? 'existing' : 'new');
const leases = ref<RelayLease[]>([]);
const selected = ref<RelayLease | undefined>();
const leaseFilter = ref('');
const loadingLeases = ref(false);
const leaseError = ref<Error | undefined>();

/** Answers may come back out of order, only the last one asked for counts */
let asked = 0;

async function listLeases(): Promise<void> {
    const request = ++asked;
    loadingLeases.value = true;
    leaseError.value = undefined;
    try {
        const found = await relay.publishableLeases(leaseFilter.value);
        if (request !== asked) return;
        leases.value = found;
        selected.value = found.find((item) => item.id === (selected.value?.id ?? wanted));
    } catch (err) {
        if (request !== asked) return;
        leaseError.value = err instanceof Error ? err : new Error(String(err));
    }
    loadingLeases.value = false;
}

// also after a relay ended, which may have renewed a lease, or lost one to somebody else
watch([choice, leaseFilter, () => !relay.session], () => {
    if (choice.value === 'existing' && relay.supported && !relay.session) void listLeases();
});

function describe(item: RelayLease): string {
    if (item.active) return 'Live now: starting takes it over';
    const end = item.expiration;
    if (end && +new Date(end) <= now.value) return 'Expired: renewed when you start';
    const shared = item.share && item.channel ? `Shared with ${item.channel}` : 'Only yours';
    return end ? `${shared} · ends ${formatTime(end, 'relative')}` : `${shared} · permanent`;
}

const scanning = ref(false);
const showLease = ref(false);
const now = ref(Date.now());
let clock: ReturnType<typeof setInterval> | undefined;

const form = ref({
    source: '',
    name: `${useMapStore().callsign} Drone`,
    duration: '12 Hours',
    channels: [] as string[],
    droneMarker: true,
    publish: false,
    keep: false,
    showOnPosition: false,
});

/** The channel list reads its selection once, so it is shown after the default is known */
const ready = ref(false);

/** The channel used last time if it is still active, or else the only active one */
async function defaultChannel(): Promise<string[]> {
    const active = (await GroupManager.list({ active: true, direction: 'IN' })).map((group) => group.name);
    const last = await relay.lastChannel();
    if (active.includes(last)) return [last];
    return active.length === 1 ? active : [];
}

onMounted(async () => {
    clock = setInterval(() => { now.value = Date.now(); }, 1000);
    await relay.detect();
    form.value.source ||= await relay.lastSource();
    try {
        form.value.channels = await defaultChannel();
    } catch (err) {
        console.warn('Failed to list channels', err);
    }
    ready.value = true;
    if (choice.value === 'existing' && relay.supported) await listLeases();
});

onBeforeUnmount(() => {
    if (clock) clearInterval(clock);
});

function scanned(value: string): void {
    scanning.value = false;
    form.value.source = value.trim();
}

async function start(): Promise<void> {
    try {
        await relay.start({
            source: form.value.source,
            leaseId: choice.value === 'existing' ? selected.value?.id : undefined,
            name: form.value.name,
            duration: DURATIONS[form.value.duration],
            channel: form.value.channels[0],
            publish: form.value.publish,
            droneMarker: form.value.droneMarker,
            keep: form.value.keep,
            showOnPosition: form.value.showOnPosition,
        });
    } catch (err) {
        // shown on this page, next to the form that has to be changed
        relay.error = err instanceof Error ? err.message : String(err);
    }
}

// a password in the address is not for whoever looks over the operator's shoulder
const shownSource = computed(() => relay.session?.source.replace(/\/\/[^/]*@/, '//'));
const live = computed(() => relay.status.source === 'connected' && relay.status.server === 'connected');

const badge = computed(() => {
    const status = relay.status;
    if (!live.value) {
        return status.source === 'reconnecting' || status.server === 'reconnecting' ? 'Reconnecting' : 'Connecting';
    }
    const seconds = Math.max(0, Math.floor((now.value - (relay.session?.started ?? now.value)) / 1000));
    const mm = String(Math.floor(seconds / 60) % 60).padStart(2, '0');
    const ss = String(seconds % 60).padStart(2, '0');
    const hours = Math.floor(seconds / 3600);
    return `LIVE ${hours ? `${hours}:` : ''}${mm}:${ss}`;
});

const CONTROLLER_HINTS = [
    'Is the controller joined to this phone\'s hotspot, or to the same Wi-Fi?',
    'Is RTSP streaming on? On a Skydio controller it is under Internal.',
    'Did its address change? Stop, then enter it or scan the QR code again.',
    // iOS asks once, and refusing looks the same as an absent controller
    ...(isIOSPlatform() ? ['Is Local Network on for this app, in the iPhone\'s Settings?'] : []),
];

const problem = computed(() => {
    const status = relay.status;
    if (status.source !== 'connected') {
        switch (status.sourceError) {
            case 'unreachable':
                return { title: 'Can\'t reach the controller', hints: CONTROLLER_HINTS };
            case 'lost':
                return { title: 'Lost the controller', hints: CONTROLLER_HINTS };
            case 'refused':
                return {
                    title: 'The controller refused the request',
                    hints: [
                        'Check the stream name at the end of the address, or scan the QR code again.',
                        'If the controller has a user name and password, put them in the address: rtsp://name:password@192.168.1.10:8554/…',
                    ],
                };
            case 'format':
                return {
                    title: 'This source cannot be relayed',
                    hints: ['It sends neither H.264 video nor MPEG-TS. If the controller has a video codec setting, choose H.264.'],
                };
        }
    }
    if (status.server !== 'connected') {
        switch (status.serverError) {
            case 'unreachable':
                return {
                    title: 'Can\'t reach the media server',
                    hints: ['Check that the phone has a Wi-Fi or mobile data connection to the internet.'],
                };
            case 'lost':
                return { title: 'Lost the media server', hints: ['Check the phone\'s internet connection.'] };
            case 'refused':
                return {
                    title: 'The media server refused the stream',
                    hints: ['The lease may have expired or been removed. Stop, then start again.'],
                };
        }
    }
    return undefined;
});

const rows = computed(() => {
    const status = relay.status;
    const receiving = status.source === 'connected';
    const telemetry = !receiving || !status.telemetry || status.telemetry === 'unknown'
        ? { ok: false, value: 'Waiting for the stream' }
        : {
            none: { ok: false, value: 'None: video only, no drone marker or footprint on the map' },
            'klv-sync': { ok: false, value: 'Synchronous KLV: the server may not pass it on' },
            klv: { ok: true, value: `${status.telemetryPerSecond ?? 0} per second` },
        }[status.telemetry];

    const channel = relay.lease?.channel;
    const marker = {
        off: { ok: true, value: 'Off' },
        waiting: { ok: false, value: 'Waiting for a position in the telemetry' },
        sending: { ok: true, value: channel ? `On the map for ${channel}` : 'On the map' },
        failed: { ok: false, value: `Not sent: ${status.markerError || 'unknown error'}` },
    }[status.marker ?? 'off'];

    return [{
        label: 'Controller',
        ok: receiving,
        value: receiving ? `Receiving ${((status.bitsPerSecond ?? 0) / 1e6).toFixed(1)} Mbit/s` : 'Not connected',
    }, {
        label: 'Telemetry (KLV)',
        ...telemetry,
    }, {
        label: 'Server',
        ok: status.server === 'connected',
        value: status.server === 'connected' ? 'Sending, encrypted' : 'Not connected',
    }, {
        label: 'Drone marker',
        ...marker,
    }];
});

const sent = computed(() => {
    const bytes = relay.status.bytesSent ?? 0;
    return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;
});
</script>
