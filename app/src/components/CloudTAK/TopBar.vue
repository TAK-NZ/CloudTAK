<template>
    <div
        ref='bar'
        class='position-absolute d-flex align-items-center cloudtak-top-bar'
        :class='compact ? "cloudtak-panel px-2" : "cloudtak-top-bar--split"'
    >
        <div
            class='d-flex align-items-center cloudtak-top-bar-section'
            :class='compact ? "flex-grow-1" : "cloudtak-panel px-2"'
            style='min-width: 0;'
        >
            <ActiveMission :compact='compact' />
        </div>

        <!-- A phone held sideways has no height for the control column, so the controls
             sit here, between the mission and the notifications -->
        <MapControlsInline
            v-if='inlineControls'
            :room='controlsRoom'
        />

        <div
            ref='actions'
            class='d-flex align-items-center flex-shrink-0 cloudtak-top-bar-section'
            :class='{ "cloudtak-panel px-2": !compact }'
        >
            <div
                v-if='compact'
                class='border-start mx-1'
                style='height: 32px;'
            />

            <div class='position-relative'>
                <TablerDropdown>
                    <TablerIconButton
                        id='map-notifications'
                        title='Notifications Icon'
                        class='cloudtak-hover'
                        :class='{ "alert-pulse": alertNotifications }'
                        :hover='false'
                    >
                        <IconAlertTriangle
                            v-if='alertNotifications'
                            :size='40'
                            stroke='1'
                            class='text-danger'
                        />
                        <IconBell
                            v-else
                            :size='40'
                            stroke='1'
                        />
                    </TablerIconButton>
                    <template #dropdown>
                        <Notifications />
                    </template>
                </TablerDropdown>

                <span
                    v-if='notifications'
                    class='badge bg-red text-white notification-count'
                    v-text='notificationCount'
                />
            </div>

            <DrawTools />

            <div
                class='border-start mx-1'
                style='height: 32px;'
            />

            <TablerIconButton
                v-if='!menuShown'
                title='Open Menu'
                class='ms-1 cloudtak-hover'
                :hover='false'
                @click='router.push("/menu")'
            >
                <IconMenu2
                    :size='40'
                    stroke='1'
                />
            </TablerIconButton>
            <TablerIconButton
                v-else
                title='Close Menu'
                class='ms-1 cloudtak-hover'
                :hover='false'
                @click='router.push("/")'
            >
                <IconX
                    :size='40'
                    stroke='1'
                />
            </TablerIconButton>
        </div>
    </div>
</template>

<script setup lang='ts'>
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue';
import { useRouter } from 'vue-router';
import { from } from 'rxjs';
import { liveQuery } from '../../database.ts';
import { useObservable } from '@vueuse/rxjs';
import { TablerIconButton, TablerDropdown } from '@tak-ps/vue-tabler';
import {
    IconAlertTriangle,
    IconMenu2,
    IconBell,
    IconX,
} from '@tabler/icons-vue';
import ActiveMission from './ActiveMission.vue';
import MapControlsInline from './MapControlsInline.vue';
import Notifications from './Notifications.vue';
import DrawTools from './DrawTools.vue';
import TAKNotification, { NotificationType } from '../../base/notification.ts';
import { useAppStore } from '../../stores/app.ts';
import { useLandscapePhone } from '../../utils/landscape-phone.ts';

defineProps<{
    menuShown: boolean;
}>();

const router = useRouter();
const appStore = useAppStore();

const compact = computed(() => appStore.isMobileDetected);
const landscapePhone = useLandscapePhone();
const inlineControls = computed(() => compact.value && landscapePhone.value);

// What the controls may take of the bar: all of it, less the padding (px-2), the buttons
// on the right, the margin around the controls and enough of the mission to stay readable
const MISSION_MIN = 150;
const BAR_PADDING = 16;
const CONTROLS_MARGIN = 8;
const bar = useTemplateRef<HTMLElement>('bar');
const actions = useTemplateRef<HTMLElement>('actions');
const barWidth = ref(0);
const actionsWidth = ref(0);
let observer: ResizeObserver | undefined;

function measure(): void {
    barWidth.value = bar.value?.clientWidth ?? 0;
    actionsWidth.value = actions.value?.offsetWidth ?? 0;
}

const controlsRoom = computed(() => {
    return Math.max(barWidth.value - BAR_PADDING - actionsWidth.value - MISSION_MIN - CONTROLS_MARGIN, 0);
});

onMounted(() => {
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    observer = new ResizeObserver(measure);
    if (bar.value) observer.observe(bar.value);
    if (actions.value) observer.observe(actions.value);
});

onBeforeUnmount(() => observer?.disconnect());

const notifications = useObservable<number>(
    from(liveQuery(async () => {
        return await TAKNotification.count()
    }))
);

const notificationCount = computed(() => {
    const count = notifications.value || 0;
    return count > 99 ? '99+' : String(count);
});

const alertNotifications = useObservable<number>(
    from(liveQuery(async () => {
        return await TAKNotification.countByType(NotificationType.Alert)
    }))
);
</script>

<style scoped>
.cloudtak-top-bar {
    z-index: 5;
    top: calc(8px + var(--status-bar-height, 0px));
    left: calc(8px + var(--cloudtak-edge-left));
    right: calc(8px + var(--cloudtak-edge-right));
    height: var(--cloudtak-top-bar-height);
}

/* Two floating panels with the map still interactive between them */
.cloudtak-top-bar--split {
    justify-content: space-between;
    pointer-events: none;
}

/* The 40px icon buttons are what set the bar's height; shrink them with it */
@media (orientation: landscape) and (max-height: 500px) {
    .cloudtak-top-bar :deep(svg.icon) {
        width: 32px;
        height: 32px;
    }
}

.cloudtak-top-bar--split .cloudtak-top-bar-section {
    height: var(--cloudtak-top-bar-height);
    pointer-events: auto;
}

@keyframes alert-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.4; }
}

.alert-pulse {
    animation: alert-pulse 1.2s ease-in-out infinite;
}

.notification-count {
    position: absolute;
    top: 0;
    right: 0;
    padding: 2px 5px;
    font-size: 11px;
    line-height: 1;
    pointer-events: none;
}
</style>
