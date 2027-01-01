/**
 * TAK.NZ: what the fork puts on the radial menu besides upstream's feature actions, which is the items plugins add with
 * `api.radial` and the menu of a breadcrumb trail. Kept apart from RadialMenu.vue so that a sync has little to merge there
 */
import { h } from 'vue';
import type { FunctionalComponent } from 'vue';
import { IconHistory, IconListDetails, IconMapPin, IconTrash, IconZoomPan } from '@tabler/icons-vue';
import router from '../router.ts';
import { useMapStore } from '../stores/map.ts';
import { zoomToTrail } from '../base/trail.ts';
import { radialItems, radialPlaceItems } from '../stores/modules/radial.ts';
import type { FeatureAction, FeatureSubject } from '../stores/modules/feature-actions.ts';

// Icon of an item a plugin adds. The markup is the plugin's own, which already runs with full access to the app
function pluginIcon(markup: string): FunctionalComponent<{ size: number; stroke: string }> {
    const icon: FunctionalComponent<{ size: number; stroke: string }> = ({ size, stroke }) => h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': stroke,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        innerHTML: markup,
    });
    icon.props = ['size', 'stroke'];
    return icon;
}

function pluginAction(key: string, label: string, icon: string, run: () => void | Promise<void>): FeatureAction {
    return {
        key: `plugin:${key}`,
        label,
        icon: pluginIcon(icon),
        onClick: async () => {
            try {
                await run();
            } catch (err) {
                console.error(`Radial item '${key}' failed`, err);
            }
        }
    };
}

/**
 * Add the items of plugins to the actions of a marker, in front of Details, or to those of a place, after New
 */
export function withPluginActions(actions: FeatureAction[], subject: FeatureSubject): FeatureAction[] {
    const result = [...actions];

    if (subject.kind === 'cot') {
        const feature = { id: subject.cot.id, properties: subject.cot.properties as Record<string, unknown> };
        const view = result.findIndex((action) => action.key === 'view');

        result.splice(view === -1 ? result.length : view, 0, ...radialItems.forFeature(feature).map((item) => {
            return pluginAction(item.key, item.label, item.icon, () => item.onClick(feature));
        }));
    } else if (subject.kind === 'point') {
        const lngLat: [number, number] = [subject.coordinates[0], subject.coordinates[1]];

        result.splice(result.findIndex((action) => action.key === 'new') + 1, 0, ...radialPlaceItems.items.value.map((item) => {
            return pluginAction(item.key, item.label, item.icon, () => item.onClick({ lngLat }));
        }));
    }

    return result;
}

/**
 * The menu of a breadcrumb trail. A trail is not a CoT, so there is nothing to edit, lock or buffer: only to open, frame,
 * list and clear. `feature` carries the UID of the CoT the trail belongs to, and `historyId` when one of its dots was clicked
 */
export function trailActions(feature: { properties?: unknown }): FeatureAction[] {
    const mapStore = useMapStore();
    const properties = (feature.properties || {}) as Record<string, unknown>;
    const uid = String(properties.id);
    const historyId = properties.historyId;

    const actions: FeatureAction[] = [{
        key: 'view',
        label: 'Details',
        icon: IconListDetails,
        onClick: () => router.push(`/cot/${encodeURIComponent(uid)}`)
    }];

    // Clicking one of the dots of a trail also offers what the CoT reported at that moment
    if (historyId) {
        actions.push({ key: 'point', label: 'Point', icon: IconMapPin, onClick: () => mapStore.history.open(String(historyId)) });
    }

    actions.push(
        { key: 'zoom', label: 'Zoom', icon: IconZoomPan, onClick: () => zoomToTrail(mapStore.map, uid) },
        { key: 'history', label: 'History', icon: IconHistory, onClick: () => router.push({ path: '/menu/history', query: { uid } }) },
        { key: 'clear', label: 'Clear', icon: IconTrash, onClick: () => mapStore.worker.db.breadcrumb.remove(uid) }
    );

    return actions;
}
