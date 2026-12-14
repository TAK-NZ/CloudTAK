<template>
    <TablerModal size='lg'>
        <div class='modal-status bg-yellow' />
        <button
            type='button'
            class='btn-close'
            aria-label='Close'
            @click='emit("close")'
        />
        <div class='modal-header text-body'>
            <div class='modal-title'>
                {{ block.title }}
            </div>
        </div>
        <div class='modal-body text-body'>
            <component
                :is='block.component'
                v-bind='block.props'
                :event='event'
                :column='column'
                :from='from'
                @close='emit("close")'
            />
        </div>
    </TablerModal>
</template>
<script setup lang='ts'>
/**
 * ColumnRuleDialog - the dialog of a rule that plugins add to a Column when it refuses an Event. The plugin draws what is in it
 */
import { TablerModal } from '@tak-ps/vue-tabler';
import type { ColumnRuleBlock, ColumnRuleColumn } from '../../stores/modules/board-column-rules.ts';
import type { EventExtensionEvent } from '../../stores/modules/event-tabs.ts';

defineProps<{
    block: ColumnRuleBlock;
    event: EventExtensionEvent;
    /** The Column the Event was moved to */
    column: ColumnRuleColumn;
    /** The Column the Event is in */
    from?: ColumnRuleColumn;
}>();

const emit = defineEmits<{
    (e: 'close'): void;
}>();
</script>
