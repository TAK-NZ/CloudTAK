import { ref } from 'vue';
import type { Ref } from 'vue';

/** The marker an item is offered for: its id and the properties the app holds for it */
export type RadialFeature = {
    id: string;
    properties: Record<string, unknown>;
};

export type RadialItemConfig = {
    /** Unique identifier for the item */
    key: string;
    /** Text for the item */
    label: string;
    /**
     * SVG markup for the icon, drawn on a 24x24 canvas. It is drawn in a white 2px rounded stroke like the other
     * items, so give paths only, for example `<path d='M5 12l14 0' />`
     */
    icon: string;
    /** Decide whether the item is offered for a marker. Without it every marker gets the item */
    match?: (feature: RadialFeature) => boolean;
    /** Called when the item is chosen */
    onClick: (feature: RadialFeature) => void | Promise<void>;
};

/** Id of the sprite symbol drawn for an item. Keys of plugins are free text, so it is made safe for an id */
export function radialSymbolId(key: string): string {
    return `radial-plugin-${key.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

/**
 * Plugin items on the radial menu that opens when a marker is tapped
 */
export class RadialItemManager {
    items: Ref<RadialItemConfig[]> = ref([]);

    /** Add an item, replacing any item with the same key */
    add(item: RadialItemConfig): void {
        this.items.value = [...this.items.value.filter((i) => i.key !== item.key), item];
    }

    remove(key: string): void {
        this.items.value = this.items.value.filter((i) => i.key !== key);
    }

    find(key: string): RadialItemConfig | undefined {
        return this.items.value.find((i) => i.key === key);
    }

    /** The items offered for a marker. A plugin that throws while matching leaves its item out and breaks nothing else */
    forFeature(feature: RadialFeature): RadialItemConfig[] {
        return this.items.value.filter((item) => {
            if (!item.match) return true;

            try {
                return item.match(feature) === true;
            } catch (err) {
                console.warn(`Radial item '${item.key}' failed to match`, err);
                return false;
            }
        });
    }
}

export const radialItems = new RadialItemManager();
