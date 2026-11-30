/**
 * Overlay slots: a basemap marks a place in its own layer stack, and an overlay asks to be drawn there.
 *
 * Both sides are written in the style JSON as layer `metadata`, which MapLibre leaves alone:
 *
 *   basemap layer   "metadata": { "cloudtak:slot": "ocean", "cloudtak:slot-position": "above" }
 *   overlay layer   "metadata": { "cloudtak:place": "ocean" }
 *
 * `above` puts the overlay directly above the tagged layer and `below` directly below it. The slot is
 * the boundary between the ocean surface and everything drawn on it: above the last ocean fill on a
 * basemap that draws water over a land-coloured background (Amazon Location), below the first land
 * fill on one that draws land over a water-coloured background (LINZ).
 *
 * A basemap with no matching slot leaves the overlay in its normal place above the basemap.
 */
export const SLOT_KEY = 'cloudtak:slot';
export const SLOT_POSITION_KEY = 'cloudtak:slot-position';
export const PLACE_KEY = 'cloudtak:place';
export type SlotPosition = 'above' | 'below';
export interface SlotAnchor {
    layerId: string;
    position: SlotPosition;
}
function metadataOf(layer: unknown): Record<string, unknown> | undefined {
    if (typeof layer !== 'object' || layer === null) return undefined;
    const metadata = (layer as { metadata?: unknown }).metadata;
    return typeof metadata === 'object' && metadata !== null ? metadata as Record<string, unknown> : undefined;
}
// Styles run to a few hundred layers and the stack comparator asks for every overlay on each compare
const placeCache = new WeakMap<object, string | null>();
/** The slot an overlay's style asks to be drawn in, or null for an ordinary overlay */
export function placeOf(styles: unknown): string | null {
    if (!Array.isArray(styles)) return null;
    const cached = placeCache.get(styles);
    if (cached !== undefined) return cached;
    let place: string | null = null;
    for (const layer of styles) {
        const value = metadataOf(layer)?.[PLACE_KEY];
        if (typeof value === 'string' && value.length) {
            place = value;
            break;
        }
    }
    placeCache.set(styles, place);
    return place;
}
/** The layer a basemap's style tags as the given slot, with the side of it the overlay goes on */
export function slotAnchor(styles: unknown, slot: string): SlotAnchor | null {
    if (!Array.isArray(styles)) return null;
    for (const layer of styles) {
        const metadata = metadataOf(layer);
        if (metadata?.[SLOT_KEY] !== slot) continue;
        const id = (layer as { id?: unknown }).id;
        if (typeof id !== 'string') continue;
        return { layerId: id, position: metadata[SLOT_POSITION_KEY] === 'below' ? 'below' : 'above' };
    }
    return null;
}
/**
 * The layer the slotted layers must sit directly below, given the map's current layer order:
 * a layer id, null when they belong at the top of the map, or undefined when the anchor is not on the map.
 */
export function slotRef(order: string[], anchor: SlotAnchor, slotted: Set<string>): string | null | undefined {
    const at = order.indexOf(anchor.layerId);
    if (at === -1) return undefined;
    if (anchor.position === 'below') return anchor.layerId;
    for (let i = at + 1; i < order.length; i++) {
        if (!slotted.has(order[i])) return order[i];
    }
    return null;
}
/** Whether the slotted layers already sit together, in order, directly below `ref` */
export function slotPlaced(order: string[], slotted: string[], ref: string | null): boolean {
    if (!slotted.length) return true;
    const end = ref === null ? order.length : order.indexOf(ref);
    if (end === -1) return false;
    const start = end - slotted.length;
    return start >= 0 && slotted.every((id, i) => order[start + i] === id);
}
