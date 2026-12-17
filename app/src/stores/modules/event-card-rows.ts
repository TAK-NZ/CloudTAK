import { markRaw, ref } from 'vue';
import type { Component, Ref } from 'vue';
import type { EventExtensionEvent } from './event-tabs.ts';

export type EventCardRowConfig = {
    /** Unique identifier of the row */
    key: string;
    /** Drawn below the Event on its card on the Event Board. It receives the Event as an `event` prop: `{ id, name, active, metadata, missions }` */
    component: Component;
    /** Decide whether the row is offered for an Event. Without it every card gets the row */
    match?: (event: EventExtensionEvent) => boolean;
};

/**
 * Plugin rows on the cards of the Event Board, below the line of the Event
 */
export class EventCardRowManager {
    rows: Ref<EventCardRowConfig[]> = ref([]);

    /** Add a row, replacing any row with the same key */
    add(row: EventCardRowConfig): void {
        if (!row.key) {
            console.warn('Failed to add Event card row, it has no key');
            return;
        }

        this.rows.value = [
            ...this.rows.value.filter((r) => r.key !== row.key),
            { ...row, component: markRaw(row.component) },
        ];
    }

    remove(key: string): void {
        this.rows.value = this.rows.value.filter((r) => r.key !== key);
    }

    /** The rows offered for an Event. A plugin that throws while matching leaves its row out and breaks nothing else */
    forEvent(event: EventExtensionEvent): EventCardRowConfig[] {
        return this.rows.value.filter((row) => {
            if (!row.match) return true;
            try {
                return row.match(event) === true;
            } catch (err) {
                console.warn(`Event card row '${row.key}' failed to match`, err);
                return false;
            }
        });
    }
}

export const eventCardRows = new EventCardRowManager();
