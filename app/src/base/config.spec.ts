import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const GET = vi.hoisted(() => vi.fn());
vi.mock('../std.ts', () => ({ server: { GET } }));
const { default: Config } = await import('./config.ts');
const { db } = await import('../database.ts');
type Reply = { data?: Record<string, unknown>; error?: { message: string } };
/** A GET that answers when the test says so, and fails when its signal is aborted */
function pending() {
    const calls: Array<{ keys: string; answer: (reply: Reply) => void; signal: AbortSignal }> = [];
    GET.mockImplementation((_path: string, init: { params: { query: { keys: string } }; signal: AbortSignal }) => new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        calls.push({ keys: init.params.query.keys, answer: resolve as (reply: Reply) => void, signal: init.signal });
    }));
    return calls;
}
beforeEach(async () => {
    GET.mockReset();
    await db.config.clear();
    await db.cache.clear();
});
afterEach(() => {
    vi.useRealTimers();
});
describe('Config.refresh (TAK-NZ/CloudTAK#391)', () => {
    it('asks once when the same keys are wanted twice at the same time', async () => {
        const calls = pending();
        const a = Config.refresh(['login::name', 'login::signup']);
        const b = Config.refresh(['login::name', 'login::signup']);
        await vi.waitFor(() => expect(calls).toHaveLength(1));
        calls[0].answer({ data: { 'login::name': 'TAK', 'login::signup': 'x' } });
        expect(await a).toEqual({ 'login::name': 'TAK', 'login::signup': 'x' });
        expect(await b).toEqual({ 'login::name': 'TAK', 'login::signup': 'x' });
        expect(GET).toHaveBeenCalledTimes(1);
    });
    it('asks only for the keys that are not already on their way', async () => {
        const calls = pending();
        const a = Config.refresh(['login::name', 'login::signup']);
        const b = Config.refresh(['login::signup', 'login::forgot']);
        await vi.waitFor(() => expect(calls).toHaveLength(2));
        expect(calls.map((c) => c.keys)).toEqual(['login::name,login::signup', 'login::forgot']);
        calls[0].answer({ data: { 'login::name': 'TAK', 'login::signup': 's' } });
        calls[1].answer({ data: { 'login::forgot': 'f' } });
        expect(await a).toEqual({ 'login::name': 'TAK', 'login::signup': 's' });
        expect(await b).toEqual({ 'login::signup': 's', 'login::forgot': 'f' });
    });
    it('asks for an image on its own, so the other keys do not wait for it', async () => {
        const calls = pending();
        const result = Config.refresh(['login::name', 'login::logo']);
        await vi.waitFor(() => expect(calls).toHaveLength(2));
        expect(calls.map((c) => c.keys).sort()).toEqual(['login::logo', 'login::name']);
        calls.find((c) => c.keys === 'login::name')!.answer({ data: { 'login::name': 'TAK' } });
        calls.find((c) => c.keys === 'login::logo')!.answer({ data: { 'login::logo': 'data:image/png;base64,AAAA' } });
        expect(await result).toEqual({ 'login::name': 'TAK', 'login::logo': 'data:image/png;base64,AAAA' });
        expect((await Config.peek(['login::logo']))['login::logo']).toBe('data:image/png;base64,AAAA');
    });
    it('keeps the small keys when the image cannot be fetched', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        GET.mockImplementation(async (_p: string, init: { params: { query: { keys: string } } }) => (
            init.params.query.keys === 'login::logo' ? { error: { message: 'boom' } } : { data: { 'login::name': 'TAK' } }
        ));
        expect(await Config.refresh(['login::name', 'login::logo'])).toEqual({ 'login::name': 'TAK' });
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });
    it('fails when the small keys cannot be fetched', async () => {
        GET.mockImplementation(async () => ({ error: { message: 'down' } }));
        await expect(Config.refresh(['login::name', 'login::logo'])).rejects.toThrow('down');
    });
    it('gives up on the small keys after 10 s and on an image after 120 s', async () => {
        vi.useFakeTimers();
        const calls = pending();
        const small = Config.refresh(['login::name']).catch((err: Error) => err);
        const image = Config.refresh(['login::logo']);
        await vi.advanceTimersByTimeAsync(0);
        expect(calls).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(10_500);
        expect(calls[0].signal.aborted).toBe(true);
        expect(calls[1].signal.aborted).toBe(false);
        expect(((await small) as Error).message).toMatch(/timed out/);
        await vi.advanceTimersByTimeAsync(110_000);
        expect(calls[1].signal.aborted).toBe(true);
        expect(await image).toEqual({});
    });
    it('can ask again once an earlier request has finished', async () => {
        GET.mockImplementation(async () => ({ data: { 'login::name': 'TAK' } }));
        await Config.refresh(['login::name']);
        await Config.refresh(['login::name']);
        expect(GET).toHaveBeenCalledTimes(2);
    });
});
describe('Config.peek and sync', () => {
    it('reads what is stored without a request', async () => {
        await db.config.bulkPut([{ key: 'login::name', value: 'Stored' }]);
        expect(await Config.peek(['login::name', 'login::logo'])).toEqual({ 'login::name': 'Stored' });
        expect(GET).not.toHaveBeenCalled();
    });
    it('list asks the server for what is not stored', async () => {
        GET.mockImplementation(async () => ({ data: { 'login::name': 'Fresh' } }));
        expect(await Config.list(['login::name'])).toEqual({ 'login::name': 'Fresh' });
        expect(GET).toHaveBeenCalledTimes(1);
    });
    it('does not fetch the images again in the daily sweep with data saver on', async () => {
        await db.config.bulkPut([
            { key: 'login::name', value: 'Old' },
            { key: 'login::logo', value: 'data:image/png;base64,AAAA' },
            { key: 'oidc::logo', value: 'data:image/png;base64,BBBB' },
        ]);
        GET.mockImplementation(async () => ({ data: { 'login::name': 'New' } }));
        await Config.sync({ skipLarge: true });
        expect(GET).toHaveBeenCalledTimes(1);
        expect(GET.mock.calls[0][1].params.query.keys).toBe('login::name');
    });
    it('fetches the images in the daily sweep otherwise', async () => {
        await db.config.bulkPut([
            { key: 'login::name', value: 'Old' },
            { key: 'login::logo', value: 'data:image/png;base64,AAAA' },
        ]);
        GET.mockImplementation(async () => ({ data: {} }));
        await Config.sync();
        expect(GET.mock.calls.map((c) => c[1].params.query.keys).sort()).toEqual(['login::logo', 'login::name']);
    });
});
