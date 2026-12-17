import { markRaw, ref } from 'vue';
import type { Component, Ref } from 'vue';

/** The Event a tab or a card row is offered for */
export type EventExtensionEvent = {
    id: string;
    name: string;
    active: boolean;
    /** The metadata of the Event, which a plugin can keep its own keys in */
    metadata: Record<string, unknown>;
    /** The Data Syncs of the Event: the name and GUID of each of its TAK Server Missions. Empty when it has none */
    missions: Array<{ name: string; guid: string }>;
};
/** The Event as a tab, a section, a card row or a rule of a plugin gets it, from an Event or from a placement on the board */
export function extensionEvent(event: { id: string; name: string; active: boolean; metadata: Record<string, unknown>; missions?: Array<{ name: string; guid: string }> }): EventExtensionEvent {
    return {
        id: event.id,
        name: event.name,
        active: event.active,
        metadata: event.metadata,
        missions: (event.missions ?? []).map((m) => ({ name: m.name, guid: m.guid })),
    };
}

/** What a tab of the page of an Event gets: the Event, and whether the user may change it */
export type EventTabEvent = EventExtensionEvent & {
    editable: boolean;
};

export type EventTabConfig = {
    /** Unique identifier. It is also the tab's part of the URL, `/event/<id>/<key>`, so use lower case letters, digits and `-` */
    key: string;
    label: string;
    /** Icon component shown before the label, and alone when the row is too narrow for labels */
    icon?: Component;
    /** Drawn as the tab's content. It receives the Event as an `event` prop: `{ id, name, active, metadata, missions, editable }`, and a `refresh` function prop that reads the Event again, to call after the plugin changed it so the page shows the change */
    component: Component;
    /** Decide whether the tab is offered for an Event. Without it every Event gets the tab */
    match?: (event: EventExtensionEvent) => boolean;
    /** A number shown as a badge after the label, such as how many things the tab holds for the Event. Nothing is shown for 0 or when it throws */
    count?: (event: EventExtensionEvent) => number;
};

/** Tabs the app has itself, which a plugin cannot take over */
const RESERVED = ['details', 'timeline', 'channels', 'assignments', 'forms'];
const KEY = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Plugin tabs on the page of an Event, after the tabs of the app
 */
export class EventTabManager {
    tabs: Ref<EventTabConfig[]> = ref([]);

    /** Add a tab, replacing any tab with the same key. A key that is reserved or not safe in a URL is refused */
    add(tab: EventTabConfig): void {
        if (RESERVED.includes(tab.key) || !KEY.test(tab.key)) {
            console.warn(`Failed to add Event tab, '${tab.key}' is not an allowed key`);
            return;
        }

        this.tabs.value = [
            ...this.tabs.value.filter((t) => t.key !== tab.key),
            { ...tab, component: markRaw(tab.component), icon: tab.icon ? markRaw(tab.icon) : undefined },
        ];
    }

    remove(key: string): void {
        this.tabs.value = this.tabs.value.filter((t) => t.key !== key);
    }

    /** The tabs offered for an Event. A plugin that throws while matching leaves its tab out and breaks nothing else */
    forEvent(event: EventExtensionEvent): EventTabConfig[] {
        return this.tabs.value.filter((tab) => {
            if (!tab.match) return true;
            try {
                return tab.match(event) === true;
            } catch (err) {
                console.warn(`Event tab '${tab.key}' failed to match`, err);
                return false;
            }
        });
    }
}

export const eventTabs = new EventTabManager();
