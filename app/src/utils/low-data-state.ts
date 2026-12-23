/*
* The current low-data decision for code that has no store to ask (TAK-NZ/CloudTAK#354).
*
* The map store sets it whenever the decision changes. Modules that cannot import the store without a cycle, such as
* the sprite cache and the offline pack downloader, read it here and can listen for the moment it turns off.
*/
let lowData = false;
const listeners = new Set<(on: boolean) => void>();

export function currentLowData(): boolean {
    return lowData;
}

export function setLowDataState(on: boolean): void {
    if (lowData === on) return;
    lowData = on;
    for (const listener of [...listeners]) {
        try {
            listener(on);
        } catch (err) {
            console.warn('A low-data listener failed', err);
        }
    }
}

/** Calls `listener` whenever the decision changes. Returns the function that stops it */
export function onLowDataState(listener: (on: boolean) => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
