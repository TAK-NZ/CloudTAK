<template>
    <TablerModal size='xl'>
        <div class='modal-status bg-yellow' />
        <button
            type='button'
            class='btn-close'
            aria-label='Close'
            @click='emit("refresh")'
        />
        <div class='modal-header'>
            <div
                v-if='disabled'
                class='d-flex align-items-center'
            >
                <VideoLeaseSourceType :source-type='editLease.source_type' />
                <div class='row mx-2'>
                    <span
                        class='modal-title'
                        v-text='editLease.name'
                    />
                    <span class='d-flex align-items-center gap-2'>
                        <span
                            v-if='editLease.source_model'
                            class='subheader'
                            v-text='editLease.source_model'
                        />
                        <span
                            v-if='showStream'
                            class='status py-0'
                            :class='stream?.ready ? "status-green" : "status-secondary"'
                            data-testid='lease-stream'
                        >
                            <span
                                class='status-dot'
                                :class='{ "status-dot-animated": stream?.ready }'
                            />
                            <span v-text='stream?.ready ? "Live" : "Waiting for video"' />
                        </span>
                    </span>
                </div>
            </div>
            <div
                v-else
                class='modal-title'
                v-text='editLease.id ? "Edit Lease" : "New Lease"'
            />

            <div class='ms-auto btn-list flex-nowrap'>
                <TablerRefreshButton
                    v-if='disabled && editLease.id'
                    title='Refresh'
                    :loading='loading'
                    @click='fetchLease'
                />

                <TablerIconButton
                    v-if='disabled && editLease.id && !readOnly'
                    title='Edit'
                    @click='disabled = false'
                >
                    <IconPencil
                        :size='32'
                        stroke='1'
                    />
                </TablerIconButton>

                <TablerDelete
                    v-if='editLease.id && !readOnly'
                    displaytype='icon'
                    @delete='deleteLease'
                />
            </div>
        </div>

        <TablerLoading v-if='loading' />
        <template v-else-if='disabled'>
            <div class='modal-body d-flex flex-column gap-3'>
                <div
                    v-if='editLease.id'
                    data-testid='lease-expiry'
                >
                    <div
                        class='border rounded px-3 py-2'
                        :class='`border-${status.colour}`'
                    >
                        <div class='d-flex align-items-center gap-2'>
                            <div>
                                <div
                                    class='fw-bold'
                                    :class='`text-${status.colour}`'
                                    v-text='status.title'
                                />
                                <div
                                    class='text-secondary small'
                                    v-text='status.detail'
                                />
                            </div>
                            <!-- Only a system admin may change a permanent lease's expiry -->
                            <button
                                v-if='(editLease.expiration || isSystemAdmin) && !readOnly && !renewing'
                                type='button'
                                class='btn btn-primary ms-auto'
                                @click='renewing = true'
                            >
                                {{ editLease.expiration ? 'Renew' : 'Set end time' }}
                            </button>
                        </div>
                        <div
                            v-if='renewing'
                            class='d-flex flex-wrap align-items-end gap-2 pt-2'
                        >
                            <TablerEnum
                                v-model='renewFor'
                                :label='editLease.expiration ? "Renew for" : "Ends after"'
                                :options='renewDurations'
                                style='width: 190px;'
                            />
                            <div class='text-secondary small pb-2'>
                                New end: {{ newEnd }}
                            </div>
                            <div class='ms-auto btn-list pb-1'>
                                <button
                                    type='button'
                                    class='btn btn-secondary'
                                    @click='renewing = false'
                                >
                                    Cancel
                                </button>
                                <button
                                    type='button'
                                    class='btn btn-primary'
                                    @click='renewLease'
                                >
                                    {{ editLease.expiration ? 'Renew lease' : 'Set end time' }}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- TAK-NZ: an expired lease too, the relay renews it on start -->
                <div v-if='relayable'>
                    <button
                        type='button'
                        class='btn btn-primary w-100'
                        @click='emit("relay", editLease.id as number)'
                    >
                        <IconDrone
                            :size='20'
                            stroke='1'
                            class='me-2'
                        />
                        Relay a drone into this lease
                    </button>
                </div>
                <template v-if='Object.keys(protocols).length'>
                    <div v-if='editLease.proxy'>
                        <CopyField
                            label='External Stream URL'
                            :model-value='editLease.proxy'
                        />
                        <div class='text-secondary small mx-1 mt-1'>
                            The Media Server pulls video from the address you provided. Nothing needs to be set up on the camera.
                        </div>
                    </div>
                    <div v-else-if='!isExpired'>
                        <div class='subheader user-select-none mx-1 mb-1'>
                            What are you doing?
                        </div>
                        <TablerPillGroup
                            v-model='mode'
                            :options='modes'
                            padding='p-0'
                        >
                            <template #option='{ option }'>
                                <IconBroadcast
                                    v-if='option.value === "publish"'
                                    :size='24'
                                    stroke='1'
                                />
                                <IconEye
                                    v-else
                                    :size='24'
                                    stroke='1'
                                />
                                <span class='mx-2'>{{ option.label }}</span>
                            </template>
                        </TablerPillGroup>
                        <div
                            class='text-secondary small mx-1 mt-1'
                            v-text='modeHint'
                        />
                    </div>

                    <template v-if='!isExpired'>
                        <div>
                            <div
                                class='subheader user-select-none mx-1 mb-1'
                                v-text='editLease.proxy ? "What does your player support?" : "What does your device or player support?"'
                            />
                            <TablerPillGroup
                                v-model='family'
                                :options='familyOptions'
                                padding='p-0'
                            />
                            <div
                                v-if='current'
                                class='text-secondary small mx-1 mt-1'
                                v-text='whip ? "OBS or this browser" : current.hint'
                            />
                        </div>

                        <div
                            v-if='selected'
                            class='d-flex flex-column gap-2'
                        >
                            <div
                                class='d-flex align-items-center mx-1'
                                style='min-height: 24px;'
                            >
                                <span
                                    v-if='selected.encrypted !== undefined'
                                    class='me-1 d-flex'
                                    :class='selected.encrypted ? "text-success" : "text-warning"'
                                    role='img'
                                    :title='protocolLockTitle(selected)'
                                    :aria-label='protocolLockTitle(selected)'
                                >
                                    <IconLock
                                        v-if='selected.encrypted'
                                        :size='16'
                                        stroke='1'
                                    />
                                    <IconLockOpen
                                        v-else
                                        :size='16'
                                        stroke='1'
                                    />
                                </span>
                                <label v-text='whip ? whip.name : selected.name' />

                                <label
                                    v-if='switchable'
                                    class='form-check form-switch ms-auto mb-0'
                                >
                                    <input
                                        v-model='encrypted'
                                        class='form-check-input'
                                        type='checkbox'
                                    >
                                    <span class='form-check-label'>Use encryption</span>
                                </label>
                            </div>

                            <div
                                class='position-relative rounded ps-2 py-2 border border-light-subtle text-break'
                                style='padding-right: 40px; min-height: 40px; background-color: rgba(0, 0, 0, 0.1);'
                                data-testid='lease-address'
                            >
                                <span
                                    v-for='(part, index) in parts'
                                    :key='index'
                                    :class='partClass[part.kind]'
                                    v-text='part.text'
                                />
                                <CopyButton
                                    :text='address'
                                    class='position-absolute'
                                    :size='24'
                                    style='right: 8px; top: 6px;'
                                />
                            </div>

                            <div class='d-flex flex-wrap gap-3 small text-secondary user-select-none mx-1'>
                                <span
                                    v-for='kind in legend'
                                    :key='kind'
                                    class='d-flex align-items-center'
                                >
                                    <span
                                        class='rounded-circle me-1'
                                        :class='partClass[kind] || "text-body"'
                                        style='width: 8px; height: 8px; background-color: currentColor;'
                                    />
                                    <span v-text='partLabel[kind]' />
                                </span>
                            </div>

                            <div
                                v-if='selected.encrypted === false'
                                class='d-flex text-warning small mx-1'
                            >
                                <IconAlertTriangle
                                    class='flex-shrink-0 me-1'
                                    :size='16'
                                    stroke='1'
                                />
                                <span>This address sends the video and its password unprotected. Use it only for equipment that cannot connect with encryption.</span>
                            </div>

                            <template v-if='whip'>
                                <CopyField
                                    v-if='secure'
                                    label='WHIP Bearer Token (OBS)'
                                    :model-value='`${editLease.stream_user}:${editLease.stream_pass}`'
                                />
                                <div>
                                    <a
                                        class='btn btn-secondary'
                                        :href='whip.publishPage'
                                        target='_blank'
                                        rel='noopener noreferrer'
                                    >Publish from this browser</a>
                                </div>
                            </template>
                            <template v-else-if='secure && separable'>
                                <label class='form-check form-switch mb-0 mx-1'>
                                    <input
                                        v-model='login'
                                        class='form-check-input'
                                        type='checkbox'
                                    >
                                    <span class='form-check-label'>Put the username and password in the address</span>
                                </label>

                                <div
                                    v-if='!login'
                                    class='row g-2'
                                >
                                    <div class='col-12 col-md-6'>
                                        <CopyField
                                            label='Username'
                                            :model-value='credentials.username'
                                        />
                                    </div>
                                    <div class='col-12 col-md-6'>
                                        <CopyField
                                            label='Password'
                                            :model-value='credentials.password'
                                        />
                                    </div>
                                </div>
                            </template>
                        </div>

                        <SlideDownHeader
                            v-model='all'
                            :label='`All ${shownProtocols.length} addresses`'
                        >
                            <div
                                v-for='protocol in shownProtocols'
                                :key='protocol.key'
                                class='pt-2'
                            >
                                <CopyField
                                    :label='protocol.name'
                                    :model-value='protocol.value'
                                >
                                    <template #label>
                                        <span
                                            v-if='protocol.encrypted !== undefined'
                                            class='me-1'
                                            :class='protocol.encrypted ? "text-success" : "text-warning"'
                                            role='img'
                                            :title='protocolLockTitle(protocol)'
                                            :aria-label='protocolLockTitle(protocol)'
                                        >
                                            <IconLock
                                                v-if='protocol.encrypted'
                                                :size='16'
                                                stroke='1'
                                            />
                                            <IconLockOpen
                                                v-else
                                                :size='16'
                                                stroke='1'
                                            />
                                        </span>
                                        <span v-text='protocol.name' />
                                    </template>
                                </CopyField>
                            </div>
                        </SlideDownHeader>
                    </template>
                </template>
                <div v-else-if='editLease.proxy'>
                    <CopyField
                        label='External Stream URL'
                        :model-value='editLease.proxy'
                    />
                </div>
            </div>
        </template>
        <template v-else>
            <div
                class='modal-body row g-2'
            >
                <div class='col-12'>
                    <TablerPillGroup
                        :model-value='typeof editLease.proxy === "string" ? "proxy" : "host"'
                        :options='[
                            { value: "host", label: "Hosted Stream URL" },
                            { value: "proxy", label: "External Stream URL" }
                        ]'
                        padding='p-1'
                        @update:model-value='(v: string) => editLease.proxy = v === "proxy" ? "" : null'
                    >
                        <template #option='{ option }'>
                            <span
                                v-if='option.value === "host"'
                                title='Provide a stream URL to push data to'
                            >
                                <IconDrone
                                    :size='24'
                                    stroke='1'
                                />
                            </span>
                            <span
                                v-else
                                title='Pull from existing external Stream URL'
                            >
                                <IconServer
                                    :size='24'
                                    stroke='1'
                                />
                            </span>
                            <span class='ms-2'>{{ option.label }}</span>
                        </template>
                    </TablerPillGroup>
                </div>
                <div
                    class='col-12'
                    :class='{ "col-md-8": !editLease.id }'
                >
                    <TablerInput
                        v-model='editLease.name'
                        description='The human readable name of the Lease'
                        :disabled='disabled'
                        :required='true'
                        label='Name'
                    />
                </div>
                <div
                    v-if='!editLease.id'
                    class='col-12 col-md-4'
                >
                    <TablerEnum
                        v-model='editLease.duration'
                        :options='durations'
                        :disabled='disabled'
                        label='Duration'
                        description='Leases remain active on the server for the duration specified. Once the lease expires the lease can be renewed without the Lease URL changing'
                    />
                </div>
                <div class='col-12 col-md-6'>
                    <TablerEnum
                        v-model='editLease.source_type'
                        default='unknown'
                        :options='[
                            "unknown",
                            "fixed",
                            "vehicle",
                            "screenshare",
                            "personal",
                            "rotor",
                            "fixedwing",
                            "uas-rotor",
                            "uas-fixedwing"
                        ]'
                        :disabled='disabled'
                        label='Source Type'
                        description='The type of sensor that is broadcasting'
                    />
                </div>
                <div class='col-12 col-md-6'>
                    <TablerInput
                        v-model='editLease.source_model'
                        :disabled='disabled'
                        label='Source Model'
                        description='Model Information about the sensor or source'
                    />
                </div>
                <div
                    v-if='typeof editLease.proxy === "string"'
                    class='col-12'
                >
                    <TablerInput
                        v-model='editLease.proxy'
                        :disabled='disabled'
                        label='Media URL'
                        :required='true'
                        :error='validateURL(editLease.proxy, { protocols: ["http", "https", "rtsp", "rtsps", "rtmp", "rtmps", "srt"] })'
                        description='Pull media into the Video Manager from an existing URL.'
                    />
                </div>
                <div
                    v-if='typeof editLease.proxy !== "string"'
                    class='col-12'
                >
                    <div class='row'>
                        <div class='col-12 col-md-6'>
                            <TablerToggle
                                v-model='secure'
                                label='Read/Write Security'
                                :disabled='disabled'
                                description='Create separate users for watching and publishing, so that only those with the publish password can send video'
                            />
                        </div>
                    </div>
                </div>
                <div class='col-12 col-md-6'>
                    <TablerToggle
                        v-model='editLease.publish'
                        label='Show in Streams'
                        :disabled='disabled'
                        description='List this video under Streams for the Channel, without a location'
                    />
                </div>
                <div class='col-12 col-md-6'>
                    <TablerToggle
                        v-model='editLease.share'
                        label='Shared Lease'
                        :disabled='disabled'
                        description='By default only you can manage this Lease. Turn on to let everyone in your Channel manage it'
                    />
                </div>
                <div
                    v-if='editLease.share || editLease.publish'
                    class='col-12'
                >
                    <div
                        v-if='!disabled'
                        style='height: 20vh; min-height: 200px; overflow-y: auto;'
                    >
                        <GroupSelect
                            v-model='channels'
                            :limit='1'
                            direction='IN'
                        />
                    </div>
                    <div
                        v-else
                        class='border border-white rounded px-2 py-2'
                    >
                        <IconAffiliate
                            :size='32'
                            stroke='1'
                        /> <span v-text='editLease.channel' />
                    </div>
                </div>
            </div>
            <div class='modal-footer d-flex'>
                <button
                    v-if='!disabled'
                    class='btn btn-secondary'
                    @click='close'
                >
                    Cancel
                </button>

                <div class='ms-auto btn-list'>
                    <button
                        v-if='!disabled'
                        class='btn btn-primary'
                        @click='saveLease'
                    >
                        Save
                    </button>
                    <button
                        v-if='disabled'
                        class='btn btn-primary'
                        @click='close'
                    >
                        Done
                    </button>
                </div>
            </div>
        </template>
    </TablerModal>
</template>

<script setup lang='ts'>
import { server } from '../../std.ts';
import { validateURL } from '../../utils/validators.ts';
import CopyField from '../../components/CloudTAK/util/CopyField.vue';
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { useFormatTime } from '../../utils/time-settings.ts';
import { isHlsSource, splitCredentials, whipUrl } from '../../components/util/video/protocol.ts';
import SlideDownHeader from '../../components/CloudTAK/util/SlideDownHeader.vue';
import CopyButton from '../../components/CloudTAK/util/CopyButton.vue';
import { ProtocolFamilies, addressParts, addressUrl, loginSeparable } from './lease-address.ts';
import type { AddressPartKind } from './lease-address.ts';
import type { paths } from '@cloudtak/api-types';
import type { VideoLease, VideoLeaseProtocols } from '../../types.ts';
import VideoLeaseSourceType from '../../components/CloudTAK/util/VideoLeaseSourceType.vue'
import GroupSelect from '../../components/util/GroupSelect.vue';
import {
    IconDrone,
    IconServer,
    IconPencil,
    IconAffiliate,
    IconLock,
    IconLockOpen,
    IconBroadcast,
    IconEye,
    IconAlertTriangle,
} from '@tabler/icons-vue';
import {
    TablerRefreshButton,
    TablerIconButton,
    TablerLoading,
    TablerToggle,
    TablerModal,
    TablerInput,
    TablerEnum,
    TablerDelete,
    TablerPillGroup
} from '@tak-ps/vue-tabler'

const props = withDefaults(defineProps<{
    lease: VideoLease,
    isSystemAdmin?: boolean
    /** Show the lease without Edit and Delete, such as the lease of a running Go Live stream */
    readOnly?: boolean
    /** TAK-NZ: offer to relay a drone's video into the lease, which only the phone apps can */
    canRelay?: boolean
}>(), {
    isSystemAdmin: false,
    readOnly: false,
    canRelay: false
});

const emit = defineEmits<{
    close: [],
    refresh: [],
    relay: [lease: number]
}>()

const mode = ref('read');
const loading = ref(true);
// A new lease starts secured: without this anyone with the address can publish to it
const secure = ref(!props.lease.id);
const disabled = ref(true);
const protocols = ref<VideoLeaseProtocols>({});

type VideoLeasePath = paths['/api/video/lease/{:lease}/metadata']['get']['responses']['200']['content']['application/json']['path'];

const stream = ref<VideoLeasePath>();
const family = ref('rtsp');
const encrypted = ref(true);
const login = ref(true);
const all = ref(false);

const modes = [
    { value: 'publish', label: 'Send video', hint: 'Set up the drone, camera or encoder' },
    { value: 'read', label: 'Watch video', hint: 'Open the stream in a player or app' },
];

const partClass: Record<AddressPartKind, string> = {
    scheme: 'text-blue',
    login: 'text-purple',
    host: '',
    port: 'text-teal',
    path: 'text-secondary',
};

const partLabel: Record<AddressPartKind, string> = {
    scheme: 'Protocol',
    login: 'Login',
    host: 'Server',
    port: 'Port',
    path: 'Stream',
};

const credentials = computed(() => {
    if (!secure.value) return { username: '', password: '' };

    if (mode.value === 'publish') {
        return {
            username: editLease.value.stream_user || '',
            password: editLease.value.stream_pass || ''
        };
    }

    return {
        username: editLease.value.read_user || '',
        password: editLease.value.read_pass || ''
    };
});

// SRT first when sending: it is encrypted and copes with a poor link
const PUBLISH_FAMILIES = ['srt', 'rtsp', 'rtmp', 'webrtc'];

type VideoProtocol = NonNullable<VideoLeaseProtocols[keyof VideoLeaseProtocols]>;

function protocolLockTitle(protocol: VideoProtocol): string {
    return protocol.note || (protocol.encrypted ? 'Encrypted' : 'Not encrypted');
}

type ShownProtocol = VideoProtocol & {
    key: string;
    value: string;
    /** The media server's page that publishes the browser's camera to this lease */
    publishPage?: string;
};

// What to publish with, best first. HLS is only for watching
const PUBLISH_ORDER = ['srt', 'rtsps', 'rtmps', 'webrtc', 'rtsp', 'rtmp'] as const;

const shownProtocols = computed<ShownProtocol[]>(() => {
    const publishing = mode.value === 'publish';
    const keys = publishing ? PUBLISH_ORDER : Object.keys(protocols.value) as Array<keyof VideoLeaseProtocols>;

    return keys.flatMap((key) => {
        const protocol = protocols.value[key];
        if (!protocol) return [];

        const value = protocolUrl(protocol.url);
        if (!publishing || key !== 'webrtc') return [{ ...protocol, key, value }];

        // Publishers use WHIP, and take the login apart from the address
        const base = splitCredentials(value).url;
        const page = new URL(base);
        page.pathname = page.pathname.replace(/\/?$/, '/publish');
        // H.264 is what TAK clients and HLS viewers can play
        page.search = '?video-codec=h264/90000';

        return [{ ...protocol, key, name: 'WebRTC (WHIP)', value: whipUrl(base), publishPage: page.toString() }];
    });
});

/** The WebRTC entry while sending: the WHIP address and the browser's publishing page */
const whip = computed(() => {
    if (mode.value !== 'publish' || family.value !== 'webrtc') return undefined;
    return shownProtocols.value.find((protocol) => protocol.key === 'webrtc');
});

const families = computed(() => {
    const available = ProtocolFamilies.filter((f) => {
        if (mode.value === 'publish' && !f.publish) return false;
        return (f.secure && protocols.value[f.secure]) || (f.plain && protocols.value[f.plain]);
    });

    if (mode.value !== 'publish') return available;

    return available.sort((a, b) => PUBLISH_FAMILIES.indexOf(a.id) - PUBLISH_FAMILIES.indexOf(b.id));
});

const current = computed(() => {
    return families.value.find((f) => f.id === family.value);
});

const switchable = computed(() => {
    const f = current.value;
    return !!(f && f.secure && f.plain && protocols.value[f.secure] && protocols.value[f.plain]);
});

const selected = computed(() => {
    const f = current.value;
    if (!f) return undefined;

    const secured = f.secure ? protocols.value[f.secure] : undefined;
    const plain = f.plain ? protocols.value[f.plain] : undefined;

    return encrypted.value ? (secured || plain) : (plain || secured);
});

const separable = computed(() => {
    return !!selected.value && loginSeparable(selected.value.url);
});

const parts = computed(() => {
    if (!selected.value) return [];
    if (whip.value) return addressParts(whip.value.value, { mode: mode.value });

    return addressParts(selected.value.url, {
        mode: mode.value,
        ...credentials.value,
        login: login.value
    });
});

const address = computed(() => {
    return parts.value.map((part) => part.text).join('');
});

const modeHint = computed(() => {
    return modes.find((option) => option.value === mode.value)?.hint || '';
});

const familyOptions = computed(() => {
    return families.value.map((f) => ({ value: f.id, label: f.label }));
});

const legend = computed(() => {
    return (Object.keys(partLabel) as AddressPartKind[]).filter((kind) => {
        return parts.value.some((part) => part.kind === kind);
    });
});

watch(mode, () => {
    family.value = mode.value === 'publish' ? 'srt' : 'rtsp';
});

// Also watches the choice, so that a protocol the media server does not have is never left selected
watch([families, family], () => {
    if (!current.value && families.value.length) {
        family.value = families.value[0].id;
    }
});

function protocolUrl(url: string): string {
    return addressUrl(url, {
        mode: mode.value,
        ...credentials.value
    });
}

const channels = ref<string[]>([]);

const durations = ref<Array<string>>(["16 Hours", "12 Hours", "6 Hours", "1 Hour"]);

const HOUR = 60 * 60 * 1000;
const formatTime = useFormatTime();

// Ticks so that the time left stays true while the lease is open
const now = ref(Date.now());
let clock: ReturnType<typeof setInterval> | undefined;

const renewing = ref(false);
const renewFor = ref('16 Hours');
/** Set once the lease is saved or renewed, as the list behind the dialog is then out of date */
const changed = ref(false);


type VideoLeaseCreateBody = paths['/api/video/lease']['post']['requestBody']['content']['application/json'];
type VideoLeaseUpdateBody = paths['/api/video/lease/{:lease}']['patch']['requestBody']['content']['application/json'];
type VideoLeaseSourceTypeValue = NonNullable<VideoLeaseCreateBody['source_type']>;

const editLease = ref<{
    id?: number
    name: string
    duration: string
    recording: boolean
    publish: boolean
    share: boolean
    channel: string | null
    source_type: VideoLeaseSourceTypeValue
    source_model: string
    proxy?: string | null
    expiration?: string | null
    stream_user: string | null
    stream_pass: string | null
    read_user: string | null
    read_pass: string | null
}>({
    name: '',
    duration: '16 Hours',
    channel: null,
    recording: false,
    publish: false,
    share: true,
    source_type: 'unknown',
    source_model: '',
    stream_user: '',
    stream_pass: '',
    read_user: '',
    read_pass: ''
});

// TAK-NZ: a hosted lease whose write login is ours to use. The server leaves it out for those who may only watch
const relayable = computed(() => {
    const item = editLease.value;
    return props.canRelay && !props.readOnly && !!item.id && typeof item.proxy !== 'string'
        && !(item.read_user && !item.stream_user);
});

const isExpired = computed(() => {
    const end = editLease.value.expiration;
    return !!end && +new Date(end) < now.value;
});

const status = computed(() => {
    const end = editLease.value.expiration;
    if (!end) return { title: 'Permanent', detail: 'This lease does not expire', colour: 'blue' };

    const left = +new Date(end) - now.value;
    const when = formatTime(end, 'full');
    // Someone who can't renew here is not told about renewing
    const detail = (hint: string) => props.readOnly ? when : `${when}. ${hint}`;

    if (left < 0) {
        return {
            title: `Expired ${formatTime(end, 'relative')}`,
            detail: detail('Renew to use it again, at the same addresses'),
            colour: 'red'
        };
    }

    return {
        title: `Ends ${formatTime(end, 'relative')}`,
        detail: detail('Renewing keeps the same addresses'),
        colour: left < HOUR ? 'yellow' : 'green'
    };
});

// A permanent lease can't be made permanent again
const renewDurations = computed(() => {
    return durations.value.filter((duration) => editLease.value.expiration || duration !== 'Permanent');
});

const newEnd = computed(() => {
    if (renewFor.value === 'Permanent') return 'never';
    return formatTime(now.value + durationSeconds(renewFor.value) * 1000, 'full');
});

/**
 * Whether the header says if video is arriving. An outside source is only pulled while someone watches,
 * so "waiting" would mislead, and the media server reports an outside HLS source as ready at all times
 */
const showStream = computed(() => {
    if (!stream.value || isExpired.value) return false;
    if (isHlsSource(editLease.value.proxy)) return false;
    return stream.value.ready || !editLease.value.proxy;
});

// Asks again while the lease is open, so that the badge follows the camera
let poll: ReturnType<typeof setInterval> | undefined;
let polling = false;

async function refreshStream(): Promise<void> {
    if (polling || document.hidden || !disabled.value || loading.value) return;
    if (!editLease.value.id || isExpired.value) return;

    polling = true;
    try {
        const res = await server.GET('/api/video/lease/{:lease}/metadata', {
            params: { path: { ':lease': editLease.value.id } }
        });
        stream.value = res.data?.path;
    } catch {
        // A badge which can't be checked is not shown, rather than left saying what it said before
        stream.value = undefined;
    }
    polling = false;
}

onBeforeUnmount(() => {
    clearInterval(clock);
    clearInterval(poll);
});

onMounted(async () => {
    clock = setInterval(() => { now.value = Date.now(); }, 30 * 1000);
    poll = setInterval(() => void refreshStream(), 10 * 1000);

    if (props.isSystemAdmin) {
        durations.value.push('Permanent');
    }

    if (props.lease.id) {
        editLease.value = {
            ...props.lease,
            duration: '16 Hours'
        }

        await fetchLease();
    } else {
        disabled.value = false;
    }

    loading.value = false
});

function close() {
    if (changed.value) emit('refresh');
    else emit('close');
}

function durationSeconds(duration: string): number {
    if (duration === 'Permanent') return 0;
    return parseInt(duration.split(' ')[0]) * 60 * 60;
}

function leaseProxy(): string | undefined {
    if (typeof editLease.value.proxy !== 'string') return undefined;

    return editLease.value.proxy;
}

async function fetchLease() {
    loading.value = true;

    disabled.value = true;

    const res = await server.GET('/api/video/lease/{:lease}', {
        params: {
            path: {
                ':lease': editLease.value.id as number
            }
        }
    });
    if (res.error) throw new Error(res.error.message);

    now.value = Date.now();
    editLease.value = {
        ...res.data,
        duration: '16 Hours'
    }

    if (editLease.value.stream_user && editLease.value.read_user) {
        secure.value = true;
    } else {
        secure.value = false;
    }

    if (editLease.value.channel) {
        channels.value = [ editLease.value.channel ];
    } else {
        channels.value = [];
    }

    const resMetadata = await server.GET('/api/video/lease/{:lease}/metadata', {
        params: {
            path: {
                ':lease': editLease.value.id as number
            }
        }
    });
    if (resMetadata.error) throw new Error(resMetadata.error.message);

    protocols.value = resMetadata.data.protocols;
    stream.value = resMetadata.data.path;

    disabled.value = true;
    loading.value = false;
}

async function renewLease() {
    loading.value = true;

    try {
        // Only the expiry is sent: the rest of the lease stays as it is
        const res = await server.PATCH('/api/video/lease/{:lease}', {
            params: {
                path: {
                    ':lease': editLease.value.id as number
                }
            },
            body: renewFor.value === 'Permanent'
                ? { permanent: true }
                : { duration: durationSeconds(renewFor.value) }
        });
        if (res.error) throw new Error(res.error.message);

        renewing.value = false;
        changed.value = true;

        await fetchLease();
    } catch (err) {
        loading.value = false;
        throw err;
    }
}

async function deleteLease() {
    try {
        loading.value = true;

        const res = await server.DELETE('/api/video/lease/{:lease}', {
            params: {
                path: {
                    ':lease': editLease.value.id as number
                }
            }
        });
        if (res.error) throw new Error(res.error.message);

        loading.value = false;

         emit('refresh');
    } catch (err) {
        loading.value = false;
        throw err;
    }
}

async function saveLease() {
    try {
        loading.value = true;

        if (editLease.value.id) {
            const body: VideoLeaseUpdateBody = {
                name: editLease.value.name,
                secure: secure.value,
                proxy: leaseProxy(),
                channel: channels.value.length ? channels.value[0] : null,
                recording: editLease.value.recording,
                publish: editLease.value.publish,
                share: editLease.value.share,
                source_type: editLease.value.source_type,
                source_model: editLease.value.source_model,
            };

            const res = await server.PATCH('/api/video/lease/{:lease}', {
                params: {
                    path: {
                        ':lease': editLease.value.id
                    }
                },
                body
            });
            if (res.error) throw new Error(res.error.message);
        } else {
            const body: VideoLeaseCreateBody = {
                name: editLease.value.name,
                ephemeral: false,
                secure: leaseProxy() === undefined && secure.value,
                channel: channels.value.length ? channels.value[0] : null,
                proxy: leaseProxy(),
                duration: durationSeconds(editLease.value.duration),
                permanent: editLease.value.duration === 'Permanent',
                recording: editLease.value.recording,
                publish: editLease.value.publish,
                share: editLease.value.share,
                source_type: editLease.value.source_type,
                source_model: editLease.value.source_model,
            };

            const res = await server.POST('/api/video/lease', {
                body
            });
            if (res.error) throw new Error(res.error.message);
            editLease.value.id = res.data.id;
        }

        changed.value = true;

        await fetchLease();
    } catch (err) {
        loading.value = false;
        throw err;
    }
}
</script>
