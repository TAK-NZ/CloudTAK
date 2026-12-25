import { db, liveQuery } from '../database.ts'
import type { DBConfig } from '../database.ts';
import { server } from '../std.ts';
import { withTimeout } from '../utils/async.ts';
import type { Subscription } from 'dexie';
import type { paths } from '@cloudtak/api-types';

export type FullConfig = paths['/api/config']['get']['responses']['200']['content']['application/json'];

// Config is read during boot, so its I/O must always settle: a stalled
// cache read falls through to the network; a stalled cache write is dropped.
const CACHE_TIMEOUT_MS = 2000;
const FETCH_TIMEOUT_MS = 10000;
/**
 * TAK.NZ: values that are images. `login::logo` is a base64 PNG of about 176 KB, 130 KB on the wire (base64 of a PNG does
 * not compress), so at 80 kbps it takes 13 s alone and the 10 s limit of a normal config request could never be met: the
 * boot of an empty app on that link failed three times and gave up (TAK-NZ/CloudTAK#391). They are asked for on their own,
 * with a limit that fits, and never as part of a request the boot waits for.
 */
export const LARGE_CONFIG_KEYS: readonly string[] = ['login::logo', 'oidc::logo'];
const LARGE_FETCH_TIMEOUT_MS = 120000;

const SYNC_CACHE_KEY = 'config';
const inflight = new Map<string, Promise<Partial<FullConfig>>>();
const SYNC_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export default class Config<K extends keyof FullConfig = keyof FullConfig> {
    key: K;
    value: FullConfig[K];
    _sub?: Subscription;

    constructor(
        key: K,
        value: FullConfig[K],
    ) {
        this.key = key;
        this.value = value;
    }

    subscribe(): void {
        if (this._sub) return;

        this._sub = liveQuery(() => db.config.get(this.key as string)).subscribe((entry) => {
            if (entry) this.value = entry.value as FullConfig[K];
        });
    }

    subscribed(): boolean {
        return !!this._sub;
    }

    destroy(): void {
        if (this._sub) {
            this._sub.unsubscribe();
        }
    }

    static async get<K extends keyof FullConfig>(key: K): Promise<Config<K> | undefined> {
        const result = await this.list([key]);

        if (result[key] === undefined) return undefined;
        return new Config<K>(key, result[key] as FullConfig[K]);
    }

    static async list(
        keys: (keyof FullConfig)[],
        opts: {
            defaults?: Partial<FullConfig>
        } = {}
    ): Promise<Partial<FullConfig>> {
        const result: Partial<FullConfig> = {};

        let db_res: (DBConfig | undefined)[];
        try {
            db_res = await withTimeout(db.config.bulkGet(keys as string[]), CACHE_TIMEOUT_MS, 'Config cache read');
        } catch (err) {
            console.warn('Config cache read failed, falling back to the network', err);
            db_res = keys.map(() => undefined);
        }

        const missing: (keyof FullConfig)[] = [];

        db_res.forEach((entry, i) => {
            if (entry) {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                result[entry.key as keyof FullConfig] = entry.value as any;
            } else {
                missing.push(keys[i]);
            }
        });

        if (missing.length) {
            const fresh = await this.refresh(missing);
            Object.assign(result, fresh);
        }

        if (opts.defaults) {
            const defaultsToSave: DBConfig[] = [];
            for (const key of keys) {
                if (result[key] === undefined && opts.defaults[key] !== undefined) {
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    result[key] = opts.defaults[key] as any;

                    // Only cache non-null defaults. A null default means "not configured",
                    // which is a sentinel value that should not be persisted — doing so would
                    // prevent the app from picking up a real value after an admin later sets
                    // the config key (until the user hard-reloads to clear IndexedDB).
                    if (opts.defaults[key] != null) {
                        defaultsToSave.push({
                            key: String(key),
                            // eslint-disable-next-line @typescript-eslint/no-explicit-any
                            value: opts.defaults[key] as any
                        });
                    }
                }
            }

            await this.persist(defaultsToSave);
        }

        return result;
    }

    /**
     * Re-fetch every cached config value if the last sweep is more than
     * 24 hours old. Failures are swallowed so a stale cache never surfaces
     * an error - the timestamp is not advanced, so the next full sync retries.
     */
    static async sync(opts: { skipLarge?: boolean } = {}): Promise<void> {
        try {
            const last = await withTimeout(db.cache.get(SYNC_CACHE_KEY), CACHE_TIMEOUT_MS, 'Config sync cache read');
            if (last && Date.now() - last.updated < SYNC_MAX_AGE_MS) return;

            // Server config keys are `::` namespaced - skip session values
            // like `token` that share the table
            const keys = (await withTimeout(db.config.toCollection().primaryKeys(), CACHE_TIMEOUT_MS, 'Config sync key read'))
                .map((key) => String(key))
                .filter((key) => key.includes('::'))
                // TAK.NZ: with data saver on the images are not fetched again every day
                .filter((key) => !(opts.skipLarge && LARGE_CONFIG_KEYS.includes(key))) as (keyof FullConfig)[];

            await this.refresh(keys);

            await withTimeout(db.cache.put({
                key: SYNC_CACHE_KEY,
                updated: Date.now()
            }), CACHE_TIMEOUT_MS, 'Config sync cache write');
        } catch (err) {
            console.warn('Config stale-sweep failed, keeping cached values', err);
        }
    }

    /**
     * Ask the server for the keys and cache what comes back. A key that is already being fetched is not asked for again:
     * the boot has several places that want the same keys at the same moment, and on a slow link each extra request is
     * a download that holds up the others. Images go in their own request (see LARGE_CONFIG_KEYS)
     */
    static async refresh(keys: (keyof FullConfig)[]): Promise<Partial<FullConfig>> {
        if (keys.length === 0) return {};
        const small = keys.filter((key) => !LARGE_CONFIG_KEYS.includes(String(key)));
        const large = keys.filter((key) => LARGE_CONFIG_KEYS.includes(String(key)));
        const waits: Array<{ request: Promise<Partial<FullConfig>>; large: boolean }> = [];
        for (const [group, timeoutMs, isLarge] of [[small, FETCH_TIMEOUT_MS, false], [large, LARGE_FETCH_TIMEOUT_MS, true]] as const) {
            const fresh = group.filter((key) => !inflight.has(String(key)));
            if (fresh.length) {
                const request = this.fetchKeys(fresh, timeoutMs).finally(() => {
                    for (const key of fresh) inflight.delete(String(key));
                });
                // Nobody else may be waiting on it when the caller that started it has gone away
                request.catch(() => undefined);
                for (const key of fresh) inflight.set(String(key), request);
            }
            for (const key of group) {
                const request = inflight.get(String(key));
                if (request && !waits.some((w) => w.request === request)) waits.push({ request, large: isLarge });
            }
        }
        const settled = await Promise.allSettled(waits.map((w) => w.request));
        const result: Partial<FullConfig> = {};
        settled.forEach((outcome, i) => {
            if (outcome.status === 'rejected') {
                // A logo that could not be fetched leaves the default one, it must not fail the keys the boot needs
                if (!waits[i].large) throw outcome.reason;
                console.warn('Config image request failed', outcome.reason);
                return;
            }
            for (const key of keys) {
                if (key in outcome.value) (result as Record<string, unknown>)[key] = outcome.value[key];
            }
        });
        return result;
    }
    private static async fetchKeys(keys: (keyof FullConfig)[], timeoutMs: number): Promise<Partial<FullConfig>> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let res;
        try {
            res = await server.GET('/api/config', {
                params: { query: { keys: keys.join(',') } },
                signal: controller.signal
            });
        } catch (err) {
            if (controller.signal.aborted) {
                throw new Error('Configuration request timed out', { cause: err });
            }
            throw err;
        } finally {
            clearTimeout(timer);
        }
        if (res.error) throw new Error(res.error.message);
        const data = res.data as Partial<FullConfig>;
        const ops: DBConfig[] = [];
        for (const key of Object.keys(data)) {
            ops.push({
                key: key,
                value: data[key as keyof FullConfig]
            });
        }
        await this.persist(ops);
        return data;
    }
    /** What is stored on this device, with no request. A key that is not stored is left out */
    static async peek(keys: (keyof FullConfig)[]): Promise<Partial<FullConfig>> {
        const result: Partial<FullConfig> = {};
        try {
            const rows = await withTimeout(db.config.bulkGet(keys as string[]), CACHE_TIMEOUT_MS, 'Config cache read');
            rows.forEach((row) => {
                if (row) (result as Record<string, unknown>)[row.key] = row.value;
            });
        } catch (err) {
            console.warn('Config cache read failed', err);
        }
        return result;
    }
    // Best-effort cache write — must not hang or fail the request that
    // produced the values.
    private static async persist(ops: DBConfig[]): Promise<void> {
        if (!ops.length) return;

        try {
            await withTimeout(db.config.bulkPut(ops), CACHE_TIMEOUT_MS, 'Config cache write');
        } catch (err) {
            console.warn('Failed to cache config values', err);
        }
    }
}
