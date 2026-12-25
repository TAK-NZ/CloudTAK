/*
* Network trouble that nobody asked to see (TAK-NZ/CloudTAK#352, #391).
*
* On a slow or lost link a background request now and then times out. The app showed each one that nothing handled as a
* "Website Error" dialog over the map, on top of a screen that was working. With data saver on, or with the device offline,
* such a failure is logged and left to the retry; a person who asked for something still gets the error from the code that
* asked.
*/
const NETWORK_TROUBLE = /timed out|unable to reach the server|appear to be offline|failed to fetch|networkerror|load failed/i;
export function isNetworkTrouble(err: unknown): boolean {
    return err instanceof Error && NETWORK_TROUBLE.test(err.message);
}
export interface LinkState {
    lowData: boolean;
    online: boolean;
}
/** True when an error that nothing handled is only network trouble on a link that is expected to have some */
export function shouldStayQuiet(err: unknown, link: LinkState): boolean {
    return isNetworkTrouble(err) && (link.lowData || !link.online);
}
