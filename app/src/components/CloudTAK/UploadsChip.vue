<template>
    <button
        v-if='shown'
        type='button'
        class='uploads-chip'
        :class='{ "uploads-chip--failed": summary.failed > 0 }'
        :title='title'
        :aria-label='`${title}. Open Uploads`'
        @click='router.push("/menu/uploads")'
    >
        <IconArrowUp
            :size='15'
            stroke='2'
        />
        {{ text }}
    </button>
</template>
<script setup lang='ts'>
// TAK.NZ: how many photos and files are waiting to be sent (TAK-NZ/CloudTAK#355). Tapping it opens the Uploads list
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { IconArrowUp } from '@tabler/icons-vue';
import { summarize, useUploads } from '../../utils/use-uploads.ts';

const router = useRouter();
const uploads = useUploads();

const summary = computed(() => summarize(uploads.value));
const count = computed(() => summary.value.waiting + summary.value.sending);
const shown = computed(() => count.value > 0 || summary.value.failed > 0);
const text = computed(() => {
    if (summary.value.failed > 0 && count.value === 0) return `${summary.value.failed} upload${summary.value.failed === 1 ? '' : 's'} refused`;
    return `${count.value} upload${count.value === 1 ? '' : 's'} ${summary.value.sending ? 'sending' : 'waiting'}`;
});
const title = computed(() => `${text.value}. Tap to see them.`);
</script>
<style scoped>
.uploads-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 9px 3px 7px;
    border-radius: 999px;
    border: 1px solid #9ec5fe;
    background: #cfe2ff;
    color: #052c65;
    font: 600 11px/16px system-ui, sans-serif;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
    white-space: nowrap;
    cursor: pointer;
}
.uploads-chip--failed {
    border-color: #f1aeb5;
    background: #f8d7da;
    color: #58151c;
}
</style>
