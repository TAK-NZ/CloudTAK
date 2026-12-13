<template>
    <component
        :is='tab.component'
        v-if='tab'
        :mission='{ guid: subscription.guid, name: subscription.meta.name, tool: subscription.meta.tool }'
    />
    <TablerNone
        v-else
        label='Tab'
        :create='false'
    />
</template>
<script setup lang='ts'>
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { TablerNone } from '@tak-ps/vue-tabler';
import type Subscription from '../../base/subscription.ts';
import { missionTabs } from '../../stores/modules/mission-tabs.ts';

const props = defineProps<{
    subscription: Subscription;
}>();

const route = useRoute();

/** The tab of a plugin that the address names, when the plugin offers it for this Data Sync */
const tab = computed(() => {
    const mission = { guid: props.subscription.guid, name: props.subscription.meta.name, tool: props.subscription.meta.tool };
    return missionTabs.forMission(mission).find((t) => t.key === route.params.tab);
});
</script>
