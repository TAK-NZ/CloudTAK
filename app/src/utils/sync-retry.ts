/*
* Tries the parts of a sync that lost a request to network trouble again, quietly (TAK-NZ/CloudTAK#352, #391).
*
* A sync that loses a request to a timeout on a slow link was not tried again until the next reconnect, so the overlay
* list, the config or the contacts stayed as they were. Only what failed is run again, after a pause that doubles, and what
* fails again later is tried again, up to MAX_RETRIES times. A new full sync, or a teardown, cancels what is waiting.
*/
import { isNetworkTrouble } from './network-errors.ts';
export const RETRY_BASE_MS = 30_000;
export const RETRY_MAX_PAUSE_MS = 5 * 60_000;
export const MAX_RETRIES = 5;
export interface RetryTask {
    name: string;
    run: () => Promise<unknown>;
}
export function retryPause(attempt: number): number {
    return Math.min(RETRY_MAX_PAUSE_MS, RETRY_BASE_MS * 2 ** (attempt - 1));
}
export default class SyncRetry {
    private timer: ReturnType<typeof setTimeout> | undefined;
    private generation = 0;
    /** Wait, then run `tasks` again. Those that fail with network trouble again are scheduled once more */
    schedule(tasks: RetryTask[], attempt = 1): void {
        if (!tasks.length || attempt > MAX_RETRIES) return;
        const generation = this.generation;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            void this.run(tasks, attempt, generation);
        }, retryPause(attempt));
    }
    get waiting(): boolean {
        return this.timer !== undefined;
    }
    /** Forget what is waiting. A retry that is already running finishes but schedules nothing */
    cancel(): void {
        this.generation++;
        clearTimeout(this.timer);
        this.timer = undefined;
    }
    private async run(tasks: RetryTask[], attempt: number, generation: number): Promise<void> {
        this.timer = undefined;
        const results = await Promise.allSettled(tasks.map((task) => task.run()));
        if (generation !== this.generation) return;
        const again: RetryTask[] = [];
        results.forEach((result, i) => {
            if (result.status === 'rejected' && isNetworkTrouble(result.reason)) again.push(tasks[i]);
            else if (result.status === 'rejected') console.warn(`Retry of ${tasks[i].name} failed`, result.reason);
        });
        this.schedule(again, attempt + 1);
    }
}
