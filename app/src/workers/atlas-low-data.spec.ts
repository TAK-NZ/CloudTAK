import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';

const setRequestLowData = vi.hoisted(() => vi.fn());
vi.mock('../std.ts', () => ({ server: { GET: vi.fn() }, bearer: () => undefined, stdurl: (url: string) => url, setRequestLowData }));

// atlas.ts creates its Atlas and announces it to the main thread when it is loaded
window.postMessage = vi.fn() as never;
const { default: Atlas } = await import('./atlas.ts');

describe('Atlas: low-data mode (TAK-NZ/CloudTAK#354)', () => {
    it('restarts the position timer only when the mode changes on a running worker', () => {
        const atlas = new Atlas();
        const setupTimer = vi.spyOn(atlas.profile, 'setupTimer').mockImplementation(() => undefined);

        // Before init(): remembered, init() starts the timer itself
        atlas.setLowData(true);
        expect(atlas.lowData).toBe(true);
        expect(setupTimer).not.toHaveBeenCalled();

        atlas.initialized = true;
        atlas.setLowData(true);
        expect(setupTimer).not.toHaveBeenCalled();

        atlas.setLowData(false);
        expect(atlas.lowData).toBe(false);
        expect(setupTimer).toHaveBeenCalledTimes(1);

        // Suspended: resume() starts the timer with the new interval
        atlas.suspended = true;
        atlas.setLowData(true);
        expect(atlas.lowData).toBe(true);
        expect(setupTimer).toHaveBeenCalledTimes(1);
    });

    it('lets the requests of the worker wait longer in low-data mode', () => {
        const atlas = new Atlas();
        vi.spyOn(atlas.conn, 'sendLowData').mockImplementation(() => undefined);
        setRequestLowData.mockClear();
        atlas.setLowData(true);
        atlas.setLowData(true);
        atlas.setLowData(false);
        expect(setRequestLowData.mock.calls).toEqual([[true], [false]]);
    });
    it('tells the server when the mode changes', () => {
        const atlas = new Atlas();
        const send = vi.spyOn(atlas.conn, 'sendLowData').mockImplementation(() => undefined);
        atlas.setLowData(true);
        atlas.setLowData(true);
        atlas.setLowData(false);
        expect(send.mock.calls).toEqual([[true], [false]]);
    });
    it('takes the mode from a network change message', async () => {
        const atlas = new Atlas();
        vi.spyOn(atlas.conn, 'setOnline').mockImplementation(() => undefined);
        const sender = new BroadcastChannel('cloudtak');
        sender.postMessage({ type: 'cloudtak:network:change', body: { online: true, lowData: true } });
        await new Promise((r) => setTimeout(r, 20));
        expect(atlas.lowData).toBe(true);
        // A sender that predates the field leaves it alone
        sender.postMessage({ type: 'cloudtak:network:change', body: { online: true } });
        await new Promise((r) => setTimeout(r, 20));
        expect(atlas.lowData).toBe(true);
        sender.close();
        atlas.channel.close();
    });
});
