import { markRaw, ref } from 'vue';
import type { Component, Ref } from 'vue';

/** The Data Sync a tab is offered for */
export type MissionTabMission = {
    guid: string;
    name: string;
    /** The tool of the Data Sync, such as `public` or `ExCheck` */
    tool?: string;
};

export type MissionTabConfig = {
    /** Unique identifier. It is also the tab's part of the URL, `/menu/missions/<guid>/ext/<key>`, so use lower case letters, digits and `-` */
    key: string;
    label: string;
    /** Icon component shown before the label, and alone when the row is too narrow for labels */
    icon?: Component;
    /** Drawn as the tab's content. It receives the Data Sync as a `mission` prop: `{ guid, name, tool }` */
    component: Component;
    /** Decide whether the tab is offered for a Data Sync. Without it every Data Sync gets the tab */
    match?: (mission: MissionTabMission) => boolean;
};

/** The tabs of the page of a Data Sync that the app has itself, which a plugin cannot take over */
const RESERVED = ['info', 'users', 'layers', 'contents', 'changes', 'logs', 'chats', 'ext'];
const KEY = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Plugin tabs on the page of a Data Sync, after the tabs of the app
 */
export class MissionTabManager {
    tabs: Ref<MissionTabConfig[]> = ref([]);

    /** Add a tab, replacing any tab with the same key. A key that is reserved or not safe in a URL is refused */
    add(tab: MissionTabConfig): void {
        if (RESERVED.includes(tab.key) || !KEY.test(tab.key)) {
            console.warn(`Failed to add Data Sync tab, '${tab.key}' is not an allowed key`);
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

    /** The tabs offered for a Data Sync. A plugin that throws while matching leaves its tab out and breaks nothing else */
    forMission(mission: MissionTabMission): MissionTabConfig[] {
        return this.tabs.value.filter((tab) => {
            if (!tab.match) return true;
            try {
                return tab.match(mission) === true;
            } catch (err) {
                console.warn(`Data Sync tab '${tab.key}' failed to match`, err);
                return false;
            }
        });
    }
}

export const missionTabs = new MissionTabManager();
