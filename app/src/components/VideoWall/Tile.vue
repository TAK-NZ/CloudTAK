<template>
    <div class='d-flex flex-column h-100 w-100 cloudtak-panel overflow-hidden'>
        <div class='d-flex align-items-center px-2 py-1 border-bottom video-wall-drag cursor-move'>
            <IconGripVertical
                :size='20'
                stroke='1'
            />
            <div
                class='text-sm text-truncate mx-2 user-select-none'
                v-text='name || "Video Stream"'
            />
            <div class='btn-list ms-auto video-wall-nodrag'>
                <TablerIconButton
                    v-if='markers.available.value || markers.shown.value'
                    :title='markers.shown.value ? "Hide markers" : "Show markers"'
                    :class='{ "video-markers-on": markers.shown.value }'
                    @click='toggleMarkers'
                >
                    <IconMapPins
                        :size='20'
                        stroke='1'
                    />
                </TablerIconButton>
                <TablerIconButton
                    title='Remove from Wall'
                    @click='emit("remove")'
                >
                    <IconX
                        :size='20'
                        stroke='1'
                    />
                </TablerIconButton>
            </div>
        </div>
        <VideoPlayer
            ref='player'
            class='flex-grow-1 overflow-hidden video-wall-nodrag video-wall-player'
            :lease='lease'
            @metadata='emit("metadata", $event)'
            @telemetry='markers.onTelemetry'
            @protocol='onProtocol'
        >
            <template #overlay>
                <VideoMarkers
                    v-if='markers.shown.value'
                    :video='player?.videoElement()'
                    :points='markers.points.value'
                    :ghosts='[]'
                    :aligning='false'
                    :images='map.image'
                />
            </template>
        </VideoPlayer>
        <VideoAlignBar
            v-if='markers.shown.value && warning'
            :warning='warning'
            :aligning='false'
            :has-target='false'
            :now='0'
        />
    </div>
</template>

<script setup lang='ts'>
/**
 * One video of the Video Wall, with the map's markers over its picture if wanted
 */
import { computed, onUnmounted, useTemplateRef } from 'vue';
import VideoPlayer from '../util/VideoPlayer.vue';
import type { VideoPlayerMetadata } from '../util/VideoPlayer.vue';
import VideoMarkers from '../util/video/VideoMarkers.vue';
import VideoAlignBar from '../util/video/VideoAlignBar.vue';
import { useVideoMarkers } from '../util/video/use-video-markers.ts';
import { askMap } from '../util/video/wall-markers.ts';
import type { PlaybackProtocol } from '../util/video/protocol.ts';
import {
    IconX,
    IconMapPins,
    IconGripVertical,
} from '@tabler/icons-vue';
import {
    TablerIconButton,
} from '@tak-ps/vue-tabler';

/** The videos of this browser's wall which have markers turned on */
const REMEMBERED_KEY = 'cloudtak-video-wall-markers';

const props = defineProps<{
    /** The video's place on the wall */
    id: string;
    name?: string;
    lease?: number;
}>();

const emit = defineEmits<{
    remove: [];
    metadata: [metadata: VideoPlayerMetadata];
}>();

const player = useTemplateRef<InstanceType<typeof VideoPlayer>>('player');

const map = askMap();
const markers = useVideoMarkers(() => player.value?.videoElement(), map.find);
onUnmounted(map.close);

const warning = computed(() => {
    if (markers.lost.value) return 'No telemetry. Markers hidden.';
    if (markers.unanswered.value) return 'Open the CloudTAK map in this browser to see markers.';
    if (markers.ground.value === 'level') return 'Camera too level to place markers.';
    if (markers.ground.value === 'unchecked') return 'No terrain to check. Markers may be far off.';
    return undefined;
});

function remembered(): string[] {
    try {
        const ids: unknown = JSON.parse(localStorage.getItem(REMEMBERED_KEY) ?? '[]');
        return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
    } catch {
        return [];
    }
}

function toggleMarkers(): void {
    const shown = !markers.shown.value;
    markers.setShown(shown);

    const others = remembered().filter((id) => id !== props.id);
    localStorage.setItem(REMEMBERED_KEY, JSON.stringify(shown ? [...others, props.id] : others));
}

function onProtocol(protocol: PlaybackProtocol): void {
    // HLS carries no KLV
    if (protocol !== 'webrtc') markers.clear();
}

if (remembered().includes(props.id)) markers.setShown(true);
</script>

<style>
.video-wall-player {
    min-height: 0;
}

.video-markers-on {
    background: rgba(28, 126, 214, 0.45) !important;
    border-radius: 6px;
}
</style>
