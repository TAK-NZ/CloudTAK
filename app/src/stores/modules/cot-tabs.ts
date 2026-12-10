import { markRaw, ref } from 'vue';
import type { Component, Ref } from 'vue';

/** The marker a tab is offered for: its id and the properties the app holds for it */
export type CoTTabFeature = {
    id: string;
    properties: Record<string, unknown>;
};

export type CoTTabConfig = {
    /** Unique identifier. It is also the tab's part of the URL, `/cot/<uid>/<key>`, so use lower case letters, digits and `-` */
    key: string;
    label: string;
    /** Icon component shown before the label, and alone when the row is too narrow for labels */
    icon?: Component;
    /** Drawn as the tab's content. It receives the marker as a `feature` prop: `{ id, properties }` */
    component: Component;
    /** Decide whether the tab is offered for a marker. Without it every marker gets the tab */
    match?: (feature: CoTTabFeature) => boolean;
    /** Where the tab goes in the row. `first` puts it in front of Details, `last` after Debug. The default is `last` */
    position?: 'first' | 'last';
    /** Open this tab, not Details, when the marker is opened without a tab in the URL */
    default?: boolean;
};

/** Tabs the app has itself, which a plugin cannot take over */
const RESERVED = ['details', 'channels', 'debug', 'appearance'];

const KEY = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Plugin tabs on the page of a marker, next to Details and Debug
 */
export class CoTTabManager {
    tabs: Ref<CoTTabConfig[]> = ref([]);

    /** Add a tab, replacing any tab with the same key. A key that is reserved or not safe in a URL is refused */
    add(tab: CoTTabConfig): void {
        if (RESERVED.includes(tab.key) || !KEY.test(tab.key)) {
            console.warn(`Failed to add marker tab, '${tab.key}' is not an allowed key`);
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

    /** The tabs offered for a marker. A plugin that throws while matching leaves its tab out and breaks nothing else */
    forFeature(feature: CoTTabFeature): CoTTabConfig[] {
        return this.tabs.value.filter((tab) => {
            if (!tab.match) return true;

            try {
                return tab.match(feature) === true;
            } catch (err) {
                console.warn(`Marker tab '${tab.key}' failed to match`, err);
                return false;
            }
        });
    }
}

export const cotTabs = new CoTTabManager();
