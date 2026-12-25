/*
* What the map does when starting fails (TAK-NZ/CloudTAK#391).
*
* A start that fails with a network timeout means the link is slow, not that something is broken, and trying again is
* what helps: on a phone at 80/30 kbps the app gave up after three attempts and showed "The request timed out" with only
* an OK button. Timeouts are retried with a growing pause and a message that says what is happening. Any other failure
* keeps the three attempts it had.
*/
export const MAX_BOOT_ATTEMPTS = 3;
/** About 8 minutes of trying on a slow link, counting the time each attempt takes */
export const MAX_SLOW_BOOT_ATTEMPTS = 12;
export const MAX_SLOW_BOOT_PAUSE_MS = 30_000;
export function isNetworkTimeout(err: unknown): boolean {
    return err instanceof Error && /timed out/i.test(err.message);
}
export interface BootStep {
    /** Try again after the pause */
    retry: boolean;
    delayMs: number;
    /** Shown on the loading screen during the pause */
    stage: string;
}
/** @param attempt the attempt that has just failed, counting from 1 */
export function nextBootStep(attempt: number, err: unknown): BootStep {
    if (isNetworkTimeout(err)) {
        return {
            retry: attempt < MAX_SLOW_BOOT_ATTEMPTS,
            delayMs: Math.min(MAX_SLOW_BOOT_PAUSE_MS, 2000 * 2 ** (attempt - 1)),
            stage: 'The connection is slow - trying again…',
        };
    }
    return { retry: attempt < MAX_BOOT_ATTEMPTS, delayMs: 1000 * attempt, stage: 'Load failed - retrying…' };
}
