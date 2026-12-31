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
                    <span
                        v-if='editLease.source_model'
                        class='subheader'
                        v-text='editLease.source_model'
                    />
                </div>
            </div>
            <div
                v-else
                class='modal-title'
                v-text='editLease.id ? "Edit Lease" : "New Lease"'
            />

            <div class='ms-auto btn-list'>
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
            <div class='modal-body row'>
                <div
                    v-if='editLease.id'
                    class='col-12 mb-3'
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
                <div
                    v-if='relayable'
                    class='col-12 mb-3'
                >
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
                <!-- An expired lease takes no video, so its addresses wait until it is renewed -->
                <template v-if='Object.keys(protocols).length && !isExpired'>
                    <div class='col-12 d-flex align-items-center'>
                        <div class='subheader user-select-none'>
                            Video Streaming Protocols
                        </div>

                        <div class='ms-auto'>
                            <div
                                v-if='editLease.proxy'
                                class='d-flex align-items-center user-select-none'
                            >
                                <IconServer
                                    :size='24'
                                    stroke='1'
                                />
                                <span class='ms-2'>External Stream URL</span>
                            </div>
                            <div
                                v-else
                                class='col-12'
                            >
                                <!-- Read vs Publish is always selectable - SRT URLs differ by mode even without credentials -->
                                <TablerPillGroup
                                    v-model='mode'
                                    :options='[
                                        { value: "read", label: "Watch" },
                                        { value: "publish", label: "Publish" }
                                    ]'
                                    padding='p-1'
                                >
                                    <template #option='{ option }'>
                                        <span
                                            v-if='option.value === "read"'
                                            title='Watch'
                                        >
                                            <IconBook2
                                                :size='24'
                                                stroke='1'
                                            />
                                        </span>
                                        <span
                                            v-else
                                            title='Publish'
                                        >
                                            <IconPencil
                                                :size='24'
                                                stroke='1'
                                            />
                                        </span>
                                        <span class='mx-2'>{{ option.label }}</span>
                                    </template>
                                </TablerPillGroup>
                            </div>
                        </div>
                    </div>
                    <template v-if='secure && mode === "publish"'>
                        <div class='col-md-6'>
                            <CopyField
                                label='Write Username'
                                :model-value='editLease.stream_user || ""'
                            />
                        </div>
                        <div class='col-md-6'>
                            <CopyField
                                label='Write Password'
                                :model-value='editLease.stream_pass || ""'
                            />
                        </div>
                    </template>
                    <template v-else-if='secure && mode === "read"'>
                        <div class='col-12 col-md-6'>
                            <CopyField
                                label='Read Username'
                                :model-value='editLease.read_user || ""'
                            />
                        </div>
                        <div class='col-12 col-md-6'>
                            <CopyField
                                label='Read Password'
                                :model-value='editLease.read_pass || ""'
                            />
                        </div>
                    </template>

                    <template
                        v-for='protocol in shownProtocols'
                        :key='protocol.key'
                    >
                        <div class='pt-2'>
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
                        <template v-if='protocol.publishPage'>
                            <div
                                v-if='secure'
                                class='pt-2'
                            >
                                <CopyField
                                    label='WHIP Bearer Token (OBS)'
                                    :model-value='`${editLease.stream_user}:${editLease.stream_pass}`'
                                />
                            </div>
                            <div class='pt-2'>
                                <a
                                    class='btn btn-secondary'
                                    :href='protocol.publishPage'
                                    target='_blank'
                                    rel='noopener noreferrer'
                                >Publish from this browser</a>
                            </div>
                        </template>
                    </template>
                </template>

                <div
                    v-if='editLease.proxy'
                    class='col-12 pt-4'
                >
                    <div class='subheader user-select-none'>
                        External Stream Config
                    </div>
                    <div class='pt-2'>
                        <CopyField
                            label='External Stream URL'
                            :model-value='editLease.proxy'
                        />
                    </div>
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
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { useFormatTime } from '../../utils/time-settings.ts';
import { splitCredentials, whipUrl } from '../../components/util/video/protocol.ts';
import type { paths } from '@cloudtak/api-types';
import type { VideoLease, VideoLeaseProtocols } from '../../types.ts';
import VideoLeaseSourceType from '../../components/CloudTAK/util/VideoLeaseSourceType.vue'
import GroupSelect from '../../components/util/GroupSelect.vue';
import {
    IconDrone,
    IconServer,
    IconPencil,
    IconBook2,
    IconAffiliate,
    IconLock,
    IconLockOpen,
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

type VideoProtocol = NonNullable<VideoLeaseProtocols[keyof VideoLeaseProtocols]>;

// Fill the mode and, for a secured lease, the credentials of the chosen mode into a protocol URL
function protocolUrl(url: string): string {
    const filled = url.replace('{{mode}}', mode.value);

    if (secure.value && mode.value === 'read') {
        return filled
            .replace('{{username}}', editLease.value.read_user || '')
            .replace('{{password}}', editLease.value.read_pass || '');
    } else if (secure.value && mode.value === 'publish') {
        return filled
            .replace('{{username}}', editLease.value.stream_user || '')
            .replace('{{password}}', editLease.value.stream_pass || '');
    }

    return filled;
}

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

onBeforeUnmount(() => clearInterval(clock));

onMounted(async () => {
    clock = setInterval(() => { now.value = Date.now(); }, 30 * 1000);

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
