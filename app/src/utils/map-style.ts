/*
* A MapLibre map has no style while its WebGL context is lost. addSource, addLayer, addSprite, addImage and setProjection
* then create an empty one, which throws away the style MapLibre saved to rebuild the map from: the basemap and the
* overlays do not come back until the page is reloaded. Anything which can run at any time has to check first.
*/

/** The part of a MapLibre map these helpers use */
export interface StyledMap {
    getStyle(): unknown;
    on(type: 'styledata', listener: () => void): unknown;
    off(type: 'styledata', listener: () => void): unknown;
}

/** Whether the map has a loaded style, so sources and layers can be added to it */
export function hasStyle(map: Pick<StyledMap, 'getStyle'>): boolean {
    return !!map.getStyle();
}

/** Resolves once the map has a loaded style: at once, or when a lost context has been restored */
export function whenStyle(map: StyledMap): Promise<void> {
    if (hasStyle(map)) return Promise.resolve();

    return new Promise((resolve) => {
        const check = () => {
            if (!hasStyle(map)) return;
            map.off('styledata', check);
            resolve();
        };
        map.on('styledata', check);
    });
}
