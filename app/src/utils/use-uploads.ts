/*
* The uploads on this device as a live list, for the screens that show them (TAK-NZ/CloudTAK#355).
*
* The queue runs in the worker and writes to the `upload` table; every context that reads the table sees the change.
*/
import { onMounted, onUnmounted, ref } from 'vue';
import type { Ref } from 'vue';
import { liveQuery } from 'dexie';
import type { Subscription } from 'dexie';
import { db } from '../database.ts';
import type { DBUpload } from '../database.ts';
import { isPendingUpload } from './upload-queue.ts';

/** Newest first */
export function useUploads(): Ref<Array<DBUpload>> {
    const uploads = ref<Array<DBUpload>>([]);
    let subscription: Subscription | undefined;

    onMounted(() => {
        subscription = liveQuery(async () => (await db.upload.orderBy('updated').reverse().toArray())).subscribe({
            next: (rows) => { uploads.value = rows; },
            error: (err) => console.warn('Could not read the uploads', err),
        });
    });
    onUnmounted(() => subscription?.unsubscribe());

    return uploads;
}

/** The uploads that are not sent yet, and how many of them need the person (refused) */
export function summarize(rows: Array<DBUpload>): { waiting: number, sending: number, failed: number } {
    return {
        waiting: rows.filter((row) => isPendingUpload(row) && row.state !== 'sending').length,
        sending: rows.filter((row) => row.state === 'sending').length,
        failed: rows.filter((row) => row.state === 'failed').length,
    };
}
