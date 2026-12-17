import { markRaw, ref } from 'vue';
import type { Component, Ref } from 'vue';
import type { EventTabEvent, EventExtensionEvent } from './event-tabs.ts';
export type EventSectionConfig = {
    /** Unique identifier. Adding a section with the key of one that exists replaces it */
    key: string;
    /** Drawn in the Details tab of the Event, after the Data Syncs. It receives the Event as an `event` prop: `{ id, name, active, metadata, missions, editable }`, and a `refresh` function prop that reads the Event again, to call after the plugin changed it (its metadata, say) so the page shows the change */
    component: Component;
    /** Decide whether the section is offered for an Event. Without it every Event gets the section */
    match?: (event: EventExtensionEvent) => boolean;
};
/**
 * Plugin sections in the Details tab of the page of an Event, after the app's own sections (Links, Data Syncs...)
 */
export class EventSectionManager {
    sections: Ref<EventSectionConfig[]> = ref([]);
    /** Add a section, replacing any section with the same key */
    add(section: EventSectionConfig): void {
        if (!section.key) {
            console.warn('Failed to add Event section, it has no key');
            return;
        }
        this.sections.value = [
            ...this.sections.value.filter((s) => s.key !== section.key),
            { ...section, component: markRaw(section.component) },
        ];
    }
    remove(key: string): void {
        this.sections.value = this.sections.value.filter((s) => s.key !== key);
    }
    /** The sections offered for an Event. A plugin that throws while matching leaves its section out and breaks nothing else */
    forEvent(event: EventExtensionEvent): EventSectionConfig[] {
        return this.sections.value.filter((section) => {
            if (!section.match) return true;
            try {
                return section.match(event) === true;
            } catch (err) {
                console.warn(`Event section '${section.key}' failed to match`, err);
                return false;
            }
        });
    }
}
export const eventSections = new EventSectionManager();
export type { EventTabEvent };
