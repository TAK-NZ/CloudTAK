<template>
    <div
        v-if='shown.length || hidden.length'
        class='d-flex align-items-center flex-shrink-0 cloudtak-ctrl-inline'
        data-test='inline-controls'
    >
        <template
            v-for='item in shown'
            :key='item.control.key'
        >
            <div
                v-if='item.groupStart'
                class='border-start mx-1 cloudtak-ctrl-inline-divider'
            />
            <div
                role='button'
                tabindex='0'
                class='cloudtak-ctrl-inline-btn cloudtak-hover'
                :data-control='item.control.key'
                :title='item.control.title'
                :aria-label='ariaLabel(item.control)'
                @click='click(item.control)'
                @keydown.enter.prevent='click(item.control)'
                @keydown.space.prevent='click(item.control)'
            >
                <component
                    :is='item.control.icon'
                    :size='28'
                    stroke='2'
                    :color='item.control.color'
                />
                <div
                    v-if='item.control.label'
                    class='cloudtak-ctrl-label'
                    v-text='item.control.label'
                />
                <span
                    v-if='item.control.badge'
                    class='cloudtak-ctrl-badge'
                    :class='{ "cloudtak-ctrl-badge--text": item.control.badge.text }'
                    :style='item.control.badge.color ? { backgroundColor: item.control.badge.color } : undefined'
                    :title='item.control.badge.label'
                    v-text='item.control.badge.text'
                />
            </div>
        </template>
        <TablerDropdown v-if='hidden.length'>
            <template #default>
                <div
                    role='button'
                    tabindex='0'
                    class='cloudtak-ctrl-inline-btn cloudtak-hover'
                    data-control='overflow'
                    title='More Controls'
                    :aria-label='hiddenBadge ? `More Controls - ${hiddenBadge.label}` : "More Controls"'
                >
                    <IconDots
                        :size='28'
                        stroke='2'
                    />
                    <span
                        v-if='hiddenBadge'
                        class='cloudtak-ctrl-badge'
                        :title='hiddenBadge.label'
                    />
                </div>
            </template>
            <template #dropdown>
                <div style='min-width: 240px;'>
                    <div
                        v-for='item in hidden'
                        :key='item.control.key'
                        class='d-flex align-items-center gap-3 py-2 px-3 cloudtak-hover cursor-pointer user-select-none'
                        :data-overflow-control='item.control.key'
                        role='button'
                        tabindex='0'
                        @click='click(item.control)'
                        @keydown.enter.prevent='click(item.control)'
                    >
                        <component
                            :is='item.control.icon'
                            :size='24'
                            stroke='1.5'
                            :color='item.control.color'
                        />
                        <span
                            class='flex-grow-1 text-truncate'
                            v-text='item.control.title'
                        />
                        <span
                            v-if='item.control.label'
                            class='text-secondary small'
                            v-text='item.control.label'
                        />
                        <span
                            v-if='item.control.badge'
                            class='badge text-white'
                            :style='{ backgroundColor: item.control.badge.color || "var(--tblr-red, #d63939)" }'
                            :title='item.control.badge.label'
                            v-text='item.control.badge.text || "!"'
                        />
                    </div>
                </div>
            </template>
        </TablerDropdown>
    </div>
</template>
<script setup lang='ts'>
/**
 * The map controls laid out in a row, for the top bar of a phone held sideways where
 * the left-hand column has no height to spare. What does not fit in `room` goes into a
 * "More Controls" menu, so no control, badge or plugin button is ever left unreachable.
 *
 * Badge styles (`.cloudtak-ctrl-badge`) are shared with, and defined in, MapControls.vue.
 */
import { computed } from 'vue';
import { IconDots } from '@tabler/icons-vue';
import { TablerDropdown } from '@tak-ps/vue-tabler';
import { useMapStore } from '../../stores/map.ts';
import type { Control, ControlBadge } from '../../stores/modules/controls.ts';

const props = defineProps<{
    /** Pixels the controls may take, including the "More Controls" button when it is needed */
    room: number;
}>();

// Keep in step with .cloudtak-ctrl-inline in the style block below
const BUTTON = 40;
const GAP = 2;
const DIVIDER = 12;

type Item = { control: Control, groupStart: boolean };

const mapStore = useMapStore();

const items = computed<Item[]>(() => {
    return mapStore.controls.groups.value.flatMap((group) => {
        return group.controls.map((control, i) => ({ control, groupStart: i === 0 }));
    });
});

const width = (item: Item): number => BUTTON + GAP + (item.groupStart ? DIVIDER : 0);

/** Controls are kept in their order, so CloudTAK's own come first and plugins overflow first */
const split = computed<{ shown: Item[], hidden: Item[] }>(() => {
    const all = items.value;

    if (all.reduce((total, item) => total + width(item), 0) <= props.room) {
        return { shown: all, hidden: [] };
    }

    // Something has to overflow, so the "More Controls" button needs its place too
    const room = props.room - (BUTTON + GAP);
    let used = 0;
    let count = 0;
    for (const item of all) {
        if (used + width(item) > room) break;
        used += width(item);
        count++;
    }

    return { shown: all.slice(0, count), hidden: all.slice(count) };
});

const shown = computed(() => split.value.shown);
const hidden = computed(() => split.value.hidden);

/** A badge on a control in the menu is shown on the button that opens it */
const hiddenBadge = computed<ControlBadge | undefined>(() => {
    return hidden.value.find((item) => item.control.badge)?.control.badge;
});

function ariaLabel(control: Control): string {
    return control.badge ? `${control.title} - ${control.badge.label}` : control.title;
}

async function click(control: Control): Promise<void> {
    try {
        await control.onClick();
    } catch (err) {
        console.error(`Map control '${control.key}' failed`, err);
    }
}
</script>
<style>
.cloudtak-ctrl-inline {
    gap: 2px;
    margin: 0 4px;
}

.cloudtak-ctrl-inline-divider {
    height: 32px;
}

.cloudtak-ctrl-inline-btn {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 40px;
    height: 40px;
    border-radius: 6px;
    cursor: pointer;
    color: inherit;
}

.cloudtak-ctrl-inline-btn:focus-visible {
    outline: 2px solid var(--tblr-primary);
    outline-offset: -2px;
}

/* No room under the icon in a 48px bar: the degree readout tucks into the corner */
.cloudtak-ctrl-inline-btn .cloudtak-ctrl-label {
    position: absolute;
    right: 1px;
    bottom: 1px;
    font-size: 9px;
    line-height: 1;
    margin: 0;
    padding: 1px 2px;
    border-radius: 3px;
    background: var(--cloudtak-panel-bg, rgba(20, 20, 25, 0.9));
}
</style>
