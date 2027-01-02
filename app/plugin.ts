import type { App } from 'vue';
import type { Component } from 'vue';
import { markRaw, toRaw, defineAsyncComponent } from 'vue';
import type { Router, RouteRecordRaw } from 'vue-router';
import type { Pinia } from 'pinia';
import { useMapStore } from './src/stores/map.ts';
import { useFloatStore } from './src/stores/float.ts';
import type { MenuItemConfig, MenuBadge, MenuItem } from './src/stores/modules/menu.ts';
import type { BottomBarItemConfig } from './src/stores/modules/bottombar.ts';
import type { ControlConfig, ControlBadge } from './src/stores/modules/controls.ts';
import { radialItems, radialPlaceItems, type RadialItemConfig, type RadialFeature, type RadialPlaceItemConfig } from './src/stores/modules/radial.ts';
import { cotTabs, type CoTTabConfig, type CoTTabFeature } from './src/stores/modules/cot-tabs.ts';
import { missionTabs, type MissionTabConfig, type MissionTabMission } from './src/stores/modules/mission-tabs.ts';
import { eventTabs, type EventTabConfig, type EventTabEvent, type EventExtensionEvent } from './src/stores/modules/event-tabs.ts';
import { eventCardRows, type EventCardRowConfig } from './src/stores/modules/event-card-rows.ts';
import { eventSections, type EventSectionConfig } from './src/stores/modules/event-sections.ts';
import { boardColumnRules, type ColumnRuleConfig, type ColumnRuleBlock, type ColumnRuleContext } from './src/stores/modules/board-column-rules.ts';
import { drawTools, type DrawToolConfig } from './src/stores/modules/draw-tools.ts';
import { DrawToolMode, type PointBuilder, type PointBuild, type PlacedPoint } from './src/stores/modules/draw.ts';
import { featureActions } from './src/stores/modules/feature-actions.ts';
import type {
    FeatureActionConfig, FeatureActionContext, FeatureActionSurface, FeatureActionRadial, FeatureActionToolbar,
    FeatureSubject, FeatureSubjectKind
} from './src/stores/modules/feature-actions.ts';
import { cotSections } from './src/stores/modules/cot-sections.ts';
import type { CoTSectionConfig, CoTSectionContext } from './src/stores/modules/cot-sections.ts';
import { queryPanels } from './src/stores/modules/query-panels.ts';
import type { QueryPanelConfig } from './src/stores/modules/query-panels.ts';
import type COT from './src/base/cot.ts';
import { db, type DBFeature, type DBFeatureHistory, FeatureHistorySource } from './src/database.ts';
import FeatureHistory, { type FeatureHistory_ListOptions } from './src/base/feature-history.ts';
import ProfileConfig from './src/base/profile.ts';
import GroupManager from './src/base/group.ts';
import type { Profile, PluginSettingList } from './src/types.ts';
import type { HistoryPopupRenderer, HistoryPointStyler, HistoryPointStyle } from './src/stores/modules/history.ts';
import { liveQuery } from 'dexie';
import { from, Observable } from 'rxjs';
import * as mapgl from 'maplibre-gl';
import { std, stdurl, server, getRuntimeToken } from './src/std.ts';
import type { InputFeature, Attachment } from './src/types.ts';
import { OriginMode } from './src/base/cot.ts';
import { mergeFeatures } from './src/utils/plugin-features.ts';
import { formatWithSettings } from './src/utils/time-settings.ts';
import type { TimeInput, TimeStyle } from './src/time.ts';
import { hasPath } from './src/router.ts';
import { WorkerMessageType } from './src/utils/events.ts';
import type { MissionChangeToolBody, WorkerMessage } from './src/utils/events.ts';

const FloatingGeneric = defineAsyncComponent(() => import('./src/components/CloudTAK/util/FloatingGeneric.vue'));

export type { MenuItemConfig, MenuBadge, MenuItem };
export type { BottomBarItemConfig };
export type { RadialItemConfig, RadialFeature, RadialPlaceItemConfig };
export type { DrawToolConfig };
export type { PointBuilder, PointBuild, PlacedPoint };
/** An icon of an iconset */
export type PluginAttachment = Attachment;
export type PluginIcon = {
    /** `<iconset uid>:<path>` */
    name: string;
    path: string;
};
/** The addresses made for icon images, so each is made once */
const iconUrls = new Map<string, string>();
/** A Data Sync the user is subscribed to */
export type PluginMission = {
    guid: string;
    name: string;
    /** The user may add and change markers in it */
    writable: boolean;
};
/** The TAK Server says a Mission with a tool of its own changed */
export type PluginMissionChange = {
    guid: string;
    /** For an ExCheck checklist this is the UID of the checklist */
    name: string;
    tool: string;
};
export type { CoTTabConfig, CoTTabFeature };
export type { MissionTabConfig, MissionTabMission };
export type { EventTabConfig, EventTabEvent, EventExtensionEvent, EventCardRowConfig, EventSectionConfig };
export type { ColumnRuleConfig, ColumnRuleBlock, ColumnRuleContext };
export type { ControlConfig, ControlBadge };
export type { FeatureActionConfig, FeatureActionContext, FeatureActionSurface, FeatureActionRadial, FeatureActionToolbar };
export type { FeatureSubject, FeatureSubjectKind };
export type { CoTSectionConfig, CoTSectionContext };
export type { QueryPanelConfig };
export type { COT };
export type { DBFeature };
export type { InputFeature };
export type { DBFeatureHistory };
export type { FeatureHistory_ListOptions };
export type { HistoryPopupRenderer, HistoryPointStyler, HistoryPointStyle };
export type { Profile };
export type { PluginSettingList };
export { FeatureHistorySource };

/** Time window for CoT history queries - TAK Server answers at most 24 hours */
export type HistoryWindow = {
    start?: string;
    end?: string;
    secago?: number;
};

export type HistoryAllOptions = HistoryWindow & {
    /** Restrict to events within [minLon, minLat, maxLon, maxLat] */
    bbox?: [number, number, number, number];
    /** TAK Server default (true) only returns a-f, a-n, a-u, a-h & b-m-r events plus chat; false returns every stored event */
    filtered?: boolean;
};

/**
 * Configuration stored with a floating pane created by the plugin API
 */
export type FloatingPaneConfig = Record<string, unknown> & {
    _component: Component;
    _actions?: Component;
    _props: Record<string, unknown>;
}

/**
 * Public representation of a floating pane managed through the plugin API
 */
export interface FloatingPane {
    uid: string;
    name?: string;
    component: Component;
    config: FloatingPaneConfig;
    height: number;
    width: number;
    x: number;
    y: number;
}

/** The server's record of a plugin installed as a bundle */
export type PluginIdentity = {
    id: string;
    name: string;
};

export interface PluginInstance {
    /**
     * Called after `install` if the server has the plugin enabled by default
     * or if the user has opted in to the plugin functionality
     */
    enable(): Promise<void>;

    /**
     * Called if the user disables the plugin, the plugin must
     * remove all functionality from the user facing app
     */
    disable(): Promise<void>;
}

export interface PluginStatic {
    /**
     * Hook called on init, note the plugin should not make itself
     * usable unless enable() is called.
     */
    install(
        app: App,
        api: PluginAPI
    ): PluginInstance | Promise<PluginInstance>;
}

/**
 * The Main Plugin API for managing CloudTAK UI functions
 */
export class PluginAPI {
    /**
     * The Vue App instance
     */
    app: App;
    /**
     * The Vue Router instance
     */
    router: Router;
    /**
     * The Pinia Store instance
     */
    pinia: Pinia;
    /**
     * The server's record of the plugin this API was handed to. Only set for
     * plugins installed on the server as a bundle
     */
    plugin?: PluginIdentity;

    /**
     * @param app The Vue App instance
     * @param router The Vue Router instance
     * @param pinia The Pinia Store instance
     */
    constructor(
        app: App,
        router: Router,
        pinia: Pinia
    ) {
        this.app = app;
        this.router = router;
        this.pinia = pinia;
    }

    /**
     * The same API handed to one plugin, recording what is registered
     * through it so that `release` can remove it
     * @param plugin The server's record of the plugin, which calls that are
     *               namespaced per plugin - such as `settings` - need
     */
    scoped(plugin?: PluginIdentity): PluginAPI {
        const api = Object.create(this) as PluginAPI;
        if (plugin) api.plugin = { id: plugin.id, name: plugin.name };
        api.owned = new Map();
        return api;
    }

    private owned?: Map<string, () => void>;

    private own(id: string, undo: () => void): void {
        this.owned?.set(id, undo);
    }

    /**
     * Remove everything the plugin registered other than its routes: menu
     * items, controls, feature actions, CoT sections, Query panels, bottom
     * bar items, floating panes and history popups and styles. CloudTAK
     * calls this after `disable`, so a plugin registers in `enable` and only
     * has to undo in `disable` what it did outside this API
     */
    release(): void {
        const owned = Array.from(this.owned?.values() || []);
        this.owned?.clear();

        for (const undo of owned) {
            try {
                undo();
            } catch (err) {
                console.warn('Failed to remove a plugin registration', err);
            }
        }
    }

    /**
     * Manage the Main Menu
     */
    get menu() {
        const mapStore = useMapStore(this.pinia);
        return {
            /**
             * Add a new item to the main menu, replacing any item with the same key
             * @param item The menu item configuration
             */
            add: (item: MenuItemConfig) => {
                const routed = item.routeExternal || (item.route.startsWith('/')
                    ? hasPath(this.router, item.route)
                    : this.router.hasRoute(item.route));

                if (!routed) {
                    console.warn(`Failed to add menu item, route '${item.route}' not found`);
                    return;
                }

                try {
                    mapStore.menu.addMenuItem(item);
                    this.own(`menu:${item.key}`, () => this.menu.remove(item.key));
                } catch (err) {
                    console.warn('Failed to add menu item, map not loaded?', err);
                }
            },
            /**
             * Remove an item from the main menu
             * @param key The key of the menu item to remove
             */
            remove: (key: string) => {
                try {
                    mapStore.menu.removeMenuItem(key);
                } catch (err) {
                    // Ignore error if menu is not loaded
                }
            }
        }
    }

    /**
     * Manage the control column on the left of the map. Controls sharing a
     * `group` are drawn in one panel: `map` joins CloudTAK's own controls,
     * any other key is a separate panel and controls without a group share
     * the `plugins` panel
     */
    get controls() {
        const mapStore = useMapStore(this.pinia);
        return {
            /**
             * Add a control to the map, replacing any control with the same key
             * @param control The control configuration
             */
            add: (control: ControlConfig) => {
                mapStore.controls.addControl(control);
                this.own(`control:${control.key}`, () => this.controls.remove(control.key));
            },
            /**
             * Remove a control from the map
             * @param key The key of the control to remove
             */
            remove: (key: string) => {
                mapStore.controls.removeControl(key);
            }
        }
    }

    /**
     * Manage the tabs on the page of a marker, next to Details and Debug. The page is reached from the radial menu,
     * a list, a search and a link, so a tab there is the one place a plugin can show its own view of a marker
     */
    get cotTabs() {
        return {
            /**
             * Add a tab to the page of the markers it matches, replacing any tab with the same key
             * @param tab The tab configuration
             */
            add: (tab: CoTTabConfig) => {
                cotTabs.add(tab);
            },
            /**
             * Remove a tab from the page of a marker
             * @param key The key of the tab to remove
             */
            remove: (key: string) => {
                cotTabs.remove(key);
            }
        }
    }

    /**
     * Manage the tools in the Drawing Tools list, after the app's own. A tool runs an action of the plugin, such as
     * opening a palette of the markers it can place
     */
    get drawTools() {
        return {
            /**
             * Add a tool to the Drawing Tools list, replacing any tool with the same key
             * @param tool The tool configuration
             */
            add: (tool: DrawToolConfig) => {
                drawTools.add(tool);
            },
            /**
             * Remove a tool from the Drawing Tools list
             * @param key The key of the tool to remove
             */
            remove: (key: string) => {
                drawTools.remove(key);
            }
        }
    }
    /**
     * Tabs on the page of a Data Sync, after the tabs of the app
     */
    get missionTabs() {
        return {
            /**
             * Add a tab to the page of the Data Syncs it matches, replacing any tab with the same key. The tab is drawn
             * with a `mission` prop: `{ guid, name, tool }`
             * @param tab The tab configuration
             */
            add: (tab: MissionTabConfig) => {
                missionTabs.add(tab);
            },
            /**
             * Remove a tab from the page of a Data Sync
             * @param key The key of the tab to remove
             */
            remove: (key: string) => {
                missionTabs.remove(key);
            }
        }
    }

    /**
     * Tabs on the page of an Event, after the tabs of the app
     */
    get eventTabs() {
        return {
            /**
             * Add a tab to the page of the Events it matches, replacing any tab with the same key. The tab is drawn with
             * an `event` prop: `{ id, name, active, metadata, editable }`, where `editable` is whether the user may change the Event
             * @param tab The tab configuration
             */
            add: (tab: EventTabConfig) => {
                eventTabs.add(tab);
            },
            /**
             * Remove a tab from the page of an Event
             * @param key The key of the tab to remove
             */
            remove: (key: string) => {
                eventTabs.remove(key);
            }
        }
    }

    /**
     * Sections in the Details tab of the page of an Event, after the Data Syncs
     */
    get eventSections() {
        return {
            /**
             * Add a section to the Details tab of the Events it matches, replacing any section with the same key. The section is
             * drawn with an `event` prop: `{ id, name, active, metadata, editable }`, where `editable` is whether the user may change the Event
             * @param section The section configuration
             */
            add: (section: EventSectionConfig) => {
                eventSections.add(section);
            },
            /**
             * Remove a section from the page of an Event
             * @param key The key of the section to remove
             */
            remove: (key: string) => {
                eventSections.remove(key);
            }
        }
    }
    /**
     * Rows on the cards of the Event Board, below the line of the Event
     */
    get eventCardRows() {
        return {
            /**
             * Add a row to the cards of the Events it matches, replacing any row with the same key. The row is drawn
             * with an `event` prop: `{ id, name, active, metadata }`
             * @param row The row configuration
             */
            add: (row: EventCardRowConfig) => {
                eventCardRows.add(row);
            },
            /**
             * Remove a row from the cards
             * @param key The key of the row to remove
             */
            remove: (key: string) => {
                eventCardRows.remove(key);
            }
        }
    }

    /**
     * Rules for the Columns of the Event Board: a setting that the editor of a Column offers, and a check that is made when
     * an Event is moved to a Column that has the setting
     */
    get boardColumnRules() {
        return {
            /**
             * Add a rule, replacing any rule with the same key. The setting is kept in the metadata of the Column under the
             * key of the rule. The check is made by this app only, and a check that throws allows the move
             * @param rule The rule configuration
             */
            add: (rule: ColumnRuleConfig) => {
                boardColumnRules.add(rule);
            },
            /**
             * Remove a rule. The settings it left on Columns stay there
             * @param key The key of the rule to remove
             */
            remove: (key: string) => {
                boardColumnRules.remove(key);
            }
        }
    }

    /**
     * The Data Syncs the user is subscribed to, which a plugin needs to say where its markers are to be filed
     */
    get missions() {
        return {
            /**
             * Stream the Data Syncs the user is subscribed to, re-emitting when a subscription is added, removed or its
             * role changes. `writable` is whether the user may add to it, which is what a plugin that files markers needs
             */
            subscribed: (): Observable<PluginMission[]> => {
                return from(liveQuery(async (): Promise<PluginMission[]> => {
                    const rows = await db.subscription.toArray();
                    return rows
                        .filter((row) => row.subscribed)
                        .map((row) => ({
                            guid: row.guid,
                            name: row.name,
                            writable: !!row.role?.permissions?.includes('MISSION_WRITE'),
                        }))
                        .sort((a, b) => a.name.localeCompare(b.name));
                })) as Observable<PluginMission[]>;
            },
            /**
             * Stream the announcements of the TAK Server that the content of a Mission with the given tool changed,
             * for a plugin that shows one: `ExCheck` is a checklist, and `name` is its UID. Only a Mission the user is
             * subscribed to is announced, and a missed announcement is not repeated, so a plugin still reads on a timer
             * and uses this to read at once. The change itself is not in the announcement, and the app stores and shows
             * nothing for these Missions
             */
            changes: (tool: string): Observable<PluginMissionChange> => {
                return new Observable<PluginMissionChange>((subscriber) => {
                    const channel = new BroadcastChannel('cloudtak');
                    channel.onmessage = (event: MessageEvent<WorkerMessage>) => {
                        if (event.data?.type !== WorkerMessageType.Mission_Change_Tool) return;
                        const body = event.data.body as MissionChangeToolBody | undefined;
                        if (!body || body.tool !== tool || !body.name) return;
                        subscriber.next({ guid: body.guid, name: body.name, tool: body.tool });
                    };
                    return () => channel.close();
                });
            },
            /**
             * GUID of the Data Sync the user has made active, which the app files the markers it draws in. Undefined when none
             */
            active: (): string | undefined => {
                const mapStore = useMapStore(this.pinia);
                return mapStore.mission?.guid;
            }
        }
    }
    /**
     * The icons of the iconsets the app holds on this device, for a plugin that shows them
     */
    get icons() {
        return {
            /**
             * The icons of an iconset, as `{ name, path }`. `name` is `<iconset uid>:<path>`, which is what a marker's
             * `icon` property and `draw.placePoint` take. Empty while the iconset has not been loaded on this device
             * @param iconset The uid of the iconset
             */
            list: async (iconset: string): Promise<PluginIcon[]> => {
                const rows = await db.icon.where('iconset').equals(iconset).toArray();
                return rows.map((row) => ({ name: row.name, path: row.path }));
            },
            /**
             * An address for the image of an icon, to use as the `src` of an `<img>`. It stays valid until the page is closed.
             * Undefined when the icon is not on this device
             * @param name The name of the icon, `<iconset uid>:<path>`
             */
            url: async (name: string): Promise<string | undefined> => {
                const known = iconUrls.get(name);
                if (known) return known;
                const row = await db.icon.get(name);
                if (!row) return undefined;
                const url = URL.createObjectURL(row.data instanceof Blob ? row.data : new Blob([row.data], { type: row.mime || 'image/png' }));
                iconUrls.set(name, url);
                return url;
            }
        }
    }
    /**
     * Pictures and other files that a marker carries, as the app's own Attachments section does
     */
    get attachments() {
        return {
            /**
             * Store a file. A marker holds it by listing the returned `hash` in its `attachments` property
             * @param file The file to store
             * @param opts `name` for a Blob that has none. `mission` is the GUID of a Data Sync to also add the file to, so that
             *             everyone who has the Data Sync can fetch it
             */
            upload: async (file: Blob, opts: { name?: string; mission?: string } = {}): Promise<PluginAttachment> => {
                const name = (file as File).name || opts.name || 'attachment';
                const url = stdurl('/api/attachment');
                if (opts.mission) url.searchParams.set('mission', opts.mission);
                const body = new FormData();
                body.append('file', file, name);
                const res = await std(url, { method: 'PUT', body }) as { hash: string };
                const found = await this.attachments.list([res.hash]);
                if (!found.length) throw new Error('The file was stored but is not listed');
                return found[0];
            },
            /**
             * Name and type of the files behind some hashes. A hash that is not stored is left out
             * @param hashes The `attachments` of a marker
             */
            list: async (hashes: string[]): Promise<PluginAttachment[]> => {
                if (!hashes.length) return [];
                const url = stdurl('/api/attachment');
                for (const hash of hashes) url.searchParams.append('hash', hash);
                const res = await std(url) as { items: PluginAttachment[] };
                return res.items;
            },
            /**
             * An address for the file, to use as the `src` of an `<img>` or a link. It carries the user's token
             * @param hash The hash of the file
             */
            url: async (hash: string): Promise<string> => {
                const url = stdurl(`/api/attachment/${encodeURIComponent(hash)}`);
                const token = await getRuntimeToken();
                if (token) url.searchParams.set('token', token);
                return url.toString();
            },
            /**
             * Open the file in a floating pane
             * @param attachment A file from `list` or `upload`
             */
            view: (attachment: PluginAttachment): void => {
                useFloatStore(this.pinia).addAttachment(attachment);
            }
        }
    }
    /**
     * Data packages, the zip files that ATAK, WinTAK and iTAK import
     */
    get packages() {
        return {
            /**
             * Make a data package of markers and save it to the device. The markers go into it as CoTs, with their detail
             * elements and the files they list in `attachments`, as when the app shares markers
             * @param opts.name     Name of the package, and of the file
             * @param opts.features The markers, as `{ id, properties, geometry }`
             * @returns the number of markers in the package
             */
            download: async (opts: { name: string, features: Array<{ id: string, properties: Record<string, unknown>, geometry: unknown }> }): Promise<number> => {
                if (!opts.features.length) throw new Error('There is nothing to put in the package');
                const content = await std(stdurl('/api/marti/package'), {
                    method: 'PUT',
                    body: {
                        name: opts.name,
                        public: false,
                        features: opts.features.map((f) => ({ id: f.id, type: 'Feature', properties: f.properties, geometry: f.geometry })),
                    },
                }) as { Hash: string };
                const url = stdurl(`/api/marti/api/files/${encodeURIComponent(content.Hash)}`);
                url.searchParams.set('name', `${opts.name}.zip`);
                await std(url, { download: `${opts.name}.zip` });
                return opts.features.length;
            },
            /**
             * The channels the user may publish a package to: the active ones the user can send into, the same list the app's
             * Create Data Package dialog offers
             */
            channels: async (): Promise<string[]> => {
                // The Event Board page has no map and so no worker: the list is then read from the server, as the worker does
                const mapStore = useMapStore(this.pinia);
                const channels = mapStore.workerStarted
                    ? await mapStore.worker.profile.loadChannels()
                    : await GroupManager.list();
                return channels.filter((channel) => channel.active && channel.direction.includes('IN')).map((channel) => channel.name);
            },
            /**
             * Make a data package of markers and publish it to channels, as the app's Create Data Package dialog does. Members of
             * the channels find it in their Data Packages list, and it is stored on the TAK Server
             * @param opts.name     Name of the package
             * @param opts.channels Names of the channels, from `channels()`. At least one
             * @param opts.features The markers, as `{ id, properties, geometry }`
             * @returns the package's `uid`, which the app's Data Packages page opens at `/menu/packages/<uid>`, and its `hash`
             */
            publish: async (opts: { name: string, channels: string[], features: Array<{ id: string, properties: Record<string, unknown>, geometry: unknown }> }): Promise<{ uid: string, hash: string }> => {
                if (!opts.features.length) throw new Error('There is nothing to put in the package');
                if (!opts.channels.length) throw new Error('Choose at least one channel');
                const content = await std(stdurl('/api/marti/package'), {
                    method: 'PUT',
                    body: {
                        type: 'FeatureCollection',
                        name: opts.name,
                        public: true,
                        groups: opts.channels,
                        keywords: [],
                        assets: [],
                        basemaps: [],
                        destinations: [],
                        features: opts.features.map((f) => ({ id: f.id, type: 'Feature', properties: f.properties, geometry: f.geometry })),
                    },
                }) as { UID: string, Hash: string };
                return { uid: content.UID, hash: content.Hash };
            }
        }
    }
    /**
     * Drop a marker the way the Draw Point tool does, and let the plugin complete it
     */
    get draw() {
        return {
            /**
             * Start the point tool. The user taps the map, and `build` is called with where, before the marker is saved.
             * It returns what to add to the marker, such as its type, callsign and `extensions`, and the Data Sync to file
             * it in, or throws to drop nothing. The marker's page opens afterwards, as for any drawn point.
             * @param opts.icon  An iconset icon as `<iconset uid>:<path>`, shown on the dropped marker
             * @param opts.build Completes the marker
             * @param opts.at    [longitude, latitude] to drop the marker at, without waiting for a tap, as for a place the
             *                   user already chose on the map
             */
            placePoint: async (opts: { icon?: string, build: PointBuilder, at?: [number, number] }): Promise<void> => {
                const mapStore = useMapStore(this.pinia);
                if (opts.at) {
                    await mapStore.draw.placePointAt(opts.at, { icon: opts.icon, build: opts.build });
                    return;
                }
                await mapStore.draw.start(DrawToolMode.POINT, { icon: opts.icon, build: opts.build });
            },
            /** Stop dropping a point, without placing anything */
            cancel: async (): Promise<void> => {
                const mapStore = useMapStore(this.pinia);
                if (mapStore.draw.mode === DrawToolMode.POINT) await mapStore.draw.stop();
            }
        }
    }
    /**
     * Manage the items on the radial menu that opens when a marker is tapped
     */
    get radial() {
        return {
            /**
             * Add an item to the radial menu of the markers it matches, replacing any item with the same key
             * @param item The item configuration
             */
            add: (item: RadialItemConfig) => {
                radialItems.add(item);
            },
            /**
             * Remove an item from the radial menu
             * @param key The key of the item to remove
             */
            remove: (key: string) => {
                radialItems.remove(key);
            },
            /**
             * Add an item to the menu that opens when the user long presses or right clicks a place on the map, next to
             * the ones that look up the place and make a marker. Replaces any place item with the same key
             * @param item The item configuration
             */
            addPlace: (item: RadialPlaceItemConfig) => {
                radialPlaceItems.add(item);
            },
            /**
             * Remove an item from the menu of a place
             * @param key The key of the item to remove
             */
            removePlace: (key: string) => {
                radialPlaceItems.remove(key);
            }
        }
    }

    /**
     * Manage Application Routes
     */
    get routes() {
        return {
            /**
             * Add a new route to the application
             * @param route The route configuration
             * @param parentName The name of the parent route to add this route to (optional)
             */
            add: (route: RouteRecordRaw, parentName?: string) => {
                if (route.name && this.router.hasRoute(route.name)) {
                    return;
                }

                if (parentName) {
                    this.router.addRoute(parentName, route);
                } else {
                    this.router.addRoute(route);
                }
            }
        }
    }

    /**
     * Map Accessors
     */
    get map(): mapgl.Map {
        const mapStore = useMapStore(this.pinia);
        return mapStore.map;
    }

    /**
     * Manage Features
     */
    get feature() {
        return {
            /**
             * List features from the local database
             * @param opts.filter   Filter options
             * @param opts.missions Also include the features of the Data Syncs the user is subscribed to. They are
             *                      stored apart from the features received live. A feature held in both is returned once
             */
            list: async (opts: {
                filter?: (feature: DBFeature) => boolean;
                missions?: boolean;
            } = {}): Promise<DBFeature[]> => {
                if (!opts.missions) {
                    return opts.filter ? db.feature.filter(opts.filter).toArray() : db.feature.toArray();
                }

                const all = mergeFeatures(await db.feature.toArray(), await db.subscription_feature.toArray());
                return opts.filter ? all.filter(opts.filter) : all;
            },

            /**
             * Stream one feature by its CoT UID, re-emitting only when that
             * row changes. Prefer this over `stream` with a filter whenever a
             * single feature is wanted - a filter scans the whole table on
             * every write anywhere in it.
             * @param uid           The CoT UID
             * @param opts.missions Also look in the Data Syncs the user is subscribed to. The copy reported most
             *                      recently is returned when both hold the feature
             */
            streamOne: (uid: string, opts: { missions?: boolean } = {}): Observable<DBFeature | undefined> => {
                return from(liveQuery(async () => {
                    const live = await db.feature.get(uid);
                    if (!opts.missions) return live;

                    const row = await db.subscription_feature.get(uid);
                    if (!row) return live;
                    return mergeFeatures(live ? [live] : [], [row])[0];
                })) as Observable<DBFeature | undefined>;
            },

            /**
             * Stream features from the local database. The filter runs over
             * the entire table and re-runs on every feature write, so keep
             * one stream per list rather than one per item.
             * @param opts.filter   Filter options
             * @param opts.missions Also include the features of the Data Syncs the user is subscribed to, see `list`
             */
            stream: (opts: {
                filter?: (feature: DBFeature) => boolean;
                missions?: boolean;
            } = {}): Observable<DBFeature[]> => {
                return from(liveQuery(async () => {
                    if (!opts.missions) {
                        return opts.filter ? db.feature.filter(opts.filter).toArray() : db.feature.toArray();
                    }

                    const all = mergeFeatures(await db.feature.toArray(), await db.subscription_feature.toArray());
                    return opts.filter ? all.filter(opts.filter) : all;
                })) as Observable<DBFeature[]>;
            },
            /**
             * Add features to the map as features authored by the user.
             *
             * `authored` makes the store treat them like features drawn by the user:
             * they are saved to the local profile and, when filed in a Data Sync, pushed
             * to the TAK Server. Each feature is copied first, so later changes to the
             * input do not reach the store.
             *
             * @param features The features to add. `id` must be unique; inside a Data Sync it must be unique per Data Sync
             * @param opts.mission GUID of a Data Sync to file the features in. The user must be subscribed to it, otherwise the add rejects
             */
            add: async (features: InputFeature[], opts: {
                mission?: string;
            } = {}): Promise<void> => {
                const mapStore = useMapStore(this.pinia);
                const input = features.map((f) => {
                    const copy = JSON.parse(JSON.stringify(f)) as InputFeature;
                    if (opts.mission) copy.origin = { mode: OriginMode.MISSION, mode_id: opts.mission };
                    return copy;
                });
                await mapStore.worker.db.addAll(input, { authored: true });
                await mapStore.refresh();
            },
            /**
             * Remove features from the map by id. Every id is tried; if any removal
             * fails the first failure is thrown after all have been attempted.
             *
             * @param ids The ids of the features to remove
             * @param opts.mission Also remove a feature that is filed in a Data Sync, which is then deleted from the Data Sync.
             *                     Without it only features received live are found
             */
            remove: async (ids: string[], opts: { mission?: boolean } = {}): Promise<void> => {
                const mapStore = useMapStore(this.pinia);
                const results = await Promise.allSettled(ids.map((id) => opts.mission
                    ? mapStore.worker.db.remove(id, { mission: true })
                    : mapStore.worker.db.remove(id)));
                const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
                if (failed) throw failed.reason;
            },

            /**
             * Manage the actions offered on a feature: in the radial menu and
             * in the button rows and More menu of the CoT, Event, Device and
             * Query views
             */
            actions: {
                /**
                 * Add an action, replacing any action with the same key
                 * @param action The action configuration
                 */
                add: <K extends FeatureSubjectKind>(action: FeatureActionConfig<K>) => {
                    featureActions.add(action as unknown as FeatureActionConfig);
                    this.own(`action:${action.key}`, () => featureActions.remove(action.key));
                },
                /**
                 * Remove an action
                 * @param key The key of the action to remove
                 */
                remove: (key: string) => {
                    featureActions.remove(key);
                }
            }
        }
    }

    /**
     * Manage CoT Marti Queries
     */
    get cot() {
        return {
            /**
             * Fetch the historic CoT points for a given UID from the TAK Server.
             *
             * Each point is returned as its own Feature retaining its temporal
             * attributes so callers can build time-series visualizations.
             *
             * @param uid  The CoT UID to fetch history for
             * @param opts Optional time window constraints
             */
            history: async (uid: string, opts: HistoryWindow = {}): Promise<DBFeature[]> => {
                const url = stdurl(`/api/marti/cot/${encodeURIComponent(uid)}/all`);
                url.searchParams.set('track', 'false');
                if (opts.start) url.searchParams.set('start', opts.start);
                if (opts.end) url.searchParams.set('end', opts.end);
                if (opts.secago !== undefined) url.searchParams.set('secago', String(opts.secago));

                const body = await std(url) as { type: string; features: DBFeature[] };
                return body.features || [];
            },

            /**
             * Fetch every historic CoT point visible to the user within a time
             * window (at most 24 hours) from the TAK Server, optionally
             * restricted to a bounding box.
             *
             * Each point is returned as its own Feature retaining its temporal
             * attributes. Nothing is stored - see `breadcrumb.history.loadAll`
             * to record and render the result.
             *
             * @param opts Time window & spatial constraints
             */
            historyAll: async (opts: HistoryAllOptions = {}): Promise<DBFeature[]> => {
                const url = stdurl('/api/marti/cot');
                if (opts.start) url.searchParams.set('start', opts.start);
                if (opts.end) url.searchParams.set('end', opts.end);
                if (opts.secago !== undefined) url.searchParams.set('secago', String(opts.secago));
                if (opts.bbox) url.searchParams.set('bbox', opts.bbox.join(','));
                if (opts.filtered !== undefined) url.searchParams.set('filtered', String(opts.filtered));

                const body = await std(url) as { type: string; features: DBFeature[] };
                return body.features || [];
            },

            /**
             * Manage the sections of the Details tab of the CoT view
             */
            sections: {
                /**
                 * Add a section, replacing any section with the same key
                 * @param section The section configuration
                 */
                add: (section: CoTSectionConfig) => {
                    cotSections.add(section);
                    this.own(`section:${section.key}`, () => cotSections.remove(section.key));
                },
                /**
                 * Remove a section
                 * @param key The key of the section to remove
                 */
                remove: (key: string) => {
                    cotSections.remove(key);
                }
            }
        }
    }

    /**
     * Manage the panels of the Query view, which describes a point on the map
     */
    get query() {
        return {
            /**
             * Add a panel, replacing any panel with the same key
             * @param panel The panel configuration
             */
            add: (panel: QueryPanelConfig) => {
                queryPanels.add(panel);
                this.own(`panel:${panel.key}`, () => queryPanels.remove(panel.key));
            },
            /**
             * Remove a panel
             * @param key The key of the panel to remove
             */
            remove: (key: string) => {
                queryPanels.remove(key);
            }
        }
    }

    /**
     * Manage Breadcrumb Trails
     */
    get breadcrumb() {
        const mapStore = useMapStore(this.pinia);
        return {
            /**
             * Manage live breadcrumb trail recording
             */
            live: {
                /**
                 * Enable live breadcrumb trail recording for a given CoT UID
                 * @param uid The CoT UID to start recording
                 */
                add: (uid: string): Promise<void> => {
                    return mapStore.worker.db.breadcrumb.set(uid, true);
                },
                /**
                 * Disable live breadcrumb trail recording for a given CoT UID
                 * @param uid The CoT UID to stop recording
                 */
                remove: (uid: string): Promise<void> => {
                    return mapStore.worker.db.breadcrumb.set(uid, false);
                },
                /**
                 * Returns all CoT UIDs that currently have live breadcrumb recording enabled
                 */
                list: (): Promise<string[]> => {
                    return mapStore.worker.db.breadcrumb.listEnabled();
                },
                /**
                 * Stream the CoT UIDs with live recording enabled, re-emitting
                 * whenever recording is enabled or disabled for any UID
                 */
                stream: (): Observable<string[]> => {
                    return from(liveQuery(async () => {
                        const rows = await db.breadcrumb.filter((row) => row.live === true).toArray();
                        return rows.map((row) => row.uid);
                    })) as Observable<string[]>;
                },
            },
            /**
             * Manage the local history of discrete, timestamped CoT points that
             * breadcrumb trails are drawn from. Every point keeps the properties
             * the CoT carried at that moment; CloudTAK renders the points and
             * the trail through them, with hover & click surfacing each point.
             */
            history: {
                /**
                 * Fetch a CoT's history from the TAK Server and record it locally
                 * @param uid  The CoT UID to load history for
                 * @param opts Time window (at most 24 hours)
                 * @returns the recorded points, oldest first
                 */
                load: async (uid: string, opts: HistoryWindow = {}): Promise<DBFeatureHistory[]> => {
                    const features = await this.cot.history(uid, opts);
                    await mapStore.worker.db.breadcrumb.ingest(features);

                    const end = opts.end ? new Date(opts.end).getTime() : Date.now();
                    const start = opts.start
                        ? new Date(opts.start).getTime()
                        : (opts.secago !== undefined ? end - opts.secago * 1000 : undefined);

                    return FeatureHistory.list({ uid, start, end: opts.end ? end : undefined });
                },
                /**
                 * Fetch every CoT's history within a time window from the TAK
                 * Server and record it locally
                 * @param opts Time window, spatial constraints and an optional
                 *             filter applied before anything is recorded
                 * @returns the number of points recorded
                 */
                loadAll: async (opts: HistoryAllOptions & {
                    filter?: (feature: DBFeature) => boolean;
                } = {}): Promise<number> => {
                    let features = await this.cot.historyAll(opts);
                    if (opts.filter) features = features.filter(opts.filter);
                    return mapStore.worker.db.breadcrumb.ingest(features);
                },
                /**
                 * Record CoT reports the plugin already holds (for example a
                 * live update it wants on the trail) as history points. Each
                 * report needs an id and a `time`/`start`; a report recorded
                 * twice overwrites itself
                 * @param features The reports to record
                 * @returns the number of points recorded
                 */
                record: (features: DBFeature[], opts: { source?: FeatureHistorySource } = {}): Promise<number> => {
                    // Vue proxies cannot cross the worker boundary (structured clone throws)
                    const plain = features.map((feature) => toRaw(feature));
                    return mapStore.worker.db.breadcrumb.ingest(plain, { source: opts.source || FeatureHistorySource.Live });
                },
                /**
                 * List recorded history points, oldest first
                 * @param opts Optional UID and time bounds
                 */
                list: (opts: FeatureHistory_ListOptions = {}): Promise<DBFeatureHistory[]> => {
                    return FeatureHistory.list(opts);
                },
                /**
                 * Stream recorded history points, re-emitting as points are
                 * recorded or cleared
                 * @param opts Optional UID and time bounds
                 */
                stream: (opts: FeatureHistory_ListOptions = {}): Observable<DBFeatureHistory[]> => {
                    return from(FeatureHistory.stream(opts)) as Observable<DBFeatureHistory[]>;
                },
                /**
                 * Remove recorded history. With a UID the trail is removed and
                 * its live recording disabled; without one every trail is cleared
                 */
                clear: async (uid?: string): Promise<void> => {
                    if (uid) {
                        await mapStore.worker.db.breadcrumb.remove(uid);
                        return;
                    }

                    await mapStore.worker.db.breadcrumb.clearAll();
                },
                /**
                 * Popup shown while hovering a history point on the map
                 */
                popup: {
                    /**
                     * Register a renderer for the hover popup. Renderers run in
                     * registration order and the first to return content wins;
                     * return nothing to fall through to CloudTAK's default body
                     * @param key      Unique key for the renderer
                     * @param renderer Returns an HTML string or element for a point
                     */
                    set: (key: string, renderer: HistoryPopupRenderer): void => {
                        mapStore.history.setPopup(key, renderer);
                        this.own(`popup:${key}`, () => this.breadcrumb.history.popup.remove(key));
                    },
                    /**
                     * Remove a previously registered renderer
                     * @param key The renderer key
                     */
                    remove: (key: string): void => {
                        try {
                            mapStore.history.removePopup(key);
                        } catch {
                            // Ignore error if the map is not loaded
                        }
                    },
                },
                /**
                 * Per-point styling of history points on the map
                 */
                style: {
                    /**
                     * Register a styler for history points. Stylers run in
                     * registration order and the first to return a style wins;
                     * return nothing to keep the trail's own colour
                     * @param key    Unique key for the styler
                     * @param styler Returns style overrides for a point
                     */
                    set: (key: string, styler: HistoryPointStyler): void => {
                        mapStore.history.setStyle(key, styler);
                        this.own(`style:${key}`, () => this.breadcrumb.history.style.remove(key));
                    },
                    /**
                     * Remove a previously registered styler
                     * @param key The styler key
                     */
                    remove: (key: string): void => {
                        try {
                            mapStore.history.removeStyle(key);
                        } catch {
                            // Ignore error if the map is not loaded
                        }
                    },
                },
            },
        }
    }

    /**
     * Manage Floating Panes on top of the Map View
     */
    get float() {
        const floatStore = useFloatStore(this.pinia);
        return {
            /**
             * Add a new floating pane
             * @param opts Floating pane configuration
             */
            add: (opts: {
                uid: string,
                name?: string,
                component: Component,
                actions?: Component,
                props?: Record<string, unknown>,
                height?: number,
                width?: number,
                x?: number,
                y?: number,
            }): FloatingPane => {
                const config: FloatingPaneConfig = {
                    _component: markRaw(opts.component),
                    _actions: opts.actions ? markRaw(opts.actions) : undefined,
                    _props: opts.props ? markRaw(opts.props) : {},
                };

                this.own(`float:${opts.uid}`, () => floatStore.delete(opts.uid));

                const pane = floatStore.add({
                    uid: opts.uid,
                    name: opts.name,
                    component: FloatingGeneric,
                    config,
                    height: opts.height,
                    width: opts.width,
                    x: opts.x,
                    y: opts.y,
                });

                return {
                    uid: pane.uid,
                    name: pane.name,
                    component: pane.component,
                    config,
                    height: pane.height,
                    width: pane.width,
                    x: pane.x,
                    y: pane.y,
                };
            },
            /**
             * Remove a floating pane
             * @param uid The unique identifier of the pane to remove
             */
            remove: (uid: string) => {
                floatStore.delete(uid);
            },
            /**
             * Check if a floating pane exists
             * @param uid The unique identifier to check
             */
            has: (uid: string): boolean => {
                return floatStore.panes.has(uid);
            }
        }
    }

    /**
     * Read the signed-in user's profile settings, such as the display units
     * chosen under Settings. Settings are read-only to plugins.
     */
    get profile() {
        return {
            /**
             * Current value of a profile setting
             * @param key The profile key, e.g. `display_radiation_dose`
             * @returns the value, or undefined until the profile has synced
             */
            get: async <K extends keyof Profile>(key: K): Promise<Profile[K] | undefined> => {
                const entry = await ProfileConfig.get(key);
                return entry ? entry.value : undefined;
            },
            /**
             * Stream a profile setting, emitting its current value and every
             * later change so views can follow the user's choice live
             * @param key The profile key
             */
            stream: <K extends keyof Profile>(key: K): Observable<Profile[K] | undefined> => {
                return from(liveQuery(async () => {
                    const entry = await db.profile.get(key);
                    return entry ? entry.value as Profile[K] : undefined;
                })) as Observable<Profile[K] | undefined>;
            },
            /**
             * Who the signed-in user is on the TAK network: the uid and callsign the app records as the author of a marker it
             * saves, and the user's CoT type. For a plugin whose data names its author
             */
            creator: async (): Promise<{ uid: string, callsign: string, type: string }> => {
                const creator = await useMapStore(this.pinia).worker.profile.creator();
                return { uid: String(creator.uid ?? ''), callsign: String(creator.callsign ?? ''), type: String(creator.type ?? '') };
            },
            /**
             * Every profile setting currently synced
             */
            list: async (): Promise<Partial<Profile>> => {
                const profile: Record<string, unknown> = {};
                for (const entry of await db.profile.toArray()) {
                    profile[entry.key] = entry.value;
                }
                return profile as Partial<Profile>;
            }
        }
    }

    /**
     * Times, shown the way the rest of the app shows them: in the time zone and on the clock of the user's settings
     * (or the organisation's, when the user chose none), and with the zone named where it matters. A plugin that
     * shows a time should use this, so that its times agree with the others. It is not there in a CloudTAK
     * older than this, so a plugin checks that it exists and keeps its own formatting otherwise
     */
    get time() {
        return {
            /**
             * A moment as text. A screen or a `computed` that calls it shows the new setting as soon as the user changes it
             * @param input  An ISO string, milliseconds or a Date
             * @param format `full` (`2026-12-13 21:24 NZDT`, the default), `short` (`21:24` today, `13 Dec 21:24`), `date`
             *               (`2026-12-13`), `day` (`13 Dec`), `time` (`21:24`), `relative` (`5 minutes ago`) or `iso` (UTC)
             */
            format: (input: TimeInput, format: TimeStyle = 'full'): string => formatWithSettings(input, format),
        };
    }
    /**
     * JSON values the plugin keeps on the server and shares with every user.
     * Any signed-in user can read them, only System Administrators can write
     * or delete. A value is limited to 1 MB and a plugin to 5 MB in total.
     * Settings are kept when a new version of the plugin is uploaded and
     * removed when the plugin is deleted from the server
     */
    get settings() {
        const plugin = this.plugin;
        if (!plugin) throw new Error('Settings are only available to plugins installed on the server');

        return {
            /**
             * The keys the plugin has stored, without their values
             */
            list: async (): Promise<PluginSettingList> => {
                const res = await server.GET('/api/plugin/{:plugin}/settings', {
                    params: { path: { ':plugin': plugin.id } },
                });

                if (res.error) throw new Error(res.error.message);
                return res.data;
            },
            /**
             * Read a value
             * @param key The setting key
             * @returns the value, or undefined when the key has not been set
             */
            get: async <T = unknown>(key: string): Promise<T | undefined> => {
                const res = await server.GET('/api/plugin/{:plugin}/settings/{:key}', {
                    params: { path: { ':plugin': plugin.id, ':key': key } },
                });

                if (res.response.status === 404) return undefined;
                if (res.error) throw new Error(res.error.message);
                return res.data.value as T;
            },
            /**
             * Create or replace a value
             * @param key   The setting key - letters, digits and `. _ : -`
             * @param value Any JSON value
             */
            set: async (key: string, value: unknown): Promise<void> => {
                const res = await server.PUT('/api/plugin/{:plugin}/settings/{:key}', {
                    params: { path: { ':plugin': plugin.id, ':key': key } },
                    body: { value },
                });

                if (res.error) throw new Error(res.error.message);
            },
            /**
             * Delete a value. Deleting a key that is not set is not an error
             * @param key The setting key
             */
            delete: async (key: string): Promise<void> => {
                const res = await server.DELETE('/api/plugin/{:plugin}/settings/{:key}', {
                    params: { path: { ':plugin': plugin.id, ':key': key } },
                });

                if (res.error && res.response.status !== 404) throw new Error(res.error.message);
            }
        }
    }

    /**
     * Manage the floating plugin pane at the bottom centre of the map.
     * The pane is only rendered while at least one item is registered.
     */
    get bottomBar() {
        const mapStore = useMapStore(this.pinia);
        return {
            /**
             * Add a component to the floating plugin pane
             * @param item The bottom bar item configuration
             */
            add: (item: BottomBarItemConfig) => {
                try {
                    mapStore.bottomBar.addItem(item);
                    this.own(`bottomBar:${item.key}`, () => this.bottomBar.remove(item.key));
                } catch (err) {
                    console.warn('Failed to add bottom bar item, map not loaded?', err);
                }
            },
            /**
             * Remove a previously registered plugin pane component by key
             * @param key The key of the item to remove
             */
            remove: (key: string) => {
                try {
                    mapStore.bottomBar.removeItem(key);
                } catch (err) {
                    // Ignore error if bottomBar is not loaded
                }
            }
        }
    }
}
