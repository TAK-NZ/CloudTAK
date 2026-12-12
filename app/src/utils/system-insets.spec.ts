import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ android: true, native: true, name: 'android' }));
const statusBar = vi.hoisted(() => ({ getInfo: vi.fn() }));
const keyboard = vi.hoisted(() => ({ addListener: vi.fn() }));

vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => platform.name } }));
vi.mock('@capacitor/status-bar', () => ({ StatusBar: statusBar }));
vi.mock('@capacitor/keyboard', () => ({ Keyboard: keyboard }));
vi.mock('./capacitor.ts', () => ({
    isAndroidPlatform: () => platform.android,
    isNativePlatform: () => platform.native,
}));

import { publishPlatform, syncStatusBarHeight, watchStatusBarHeight, watchKeyboardHeight } from './system-insets.ts';

const root = (): CSSStyleDeclaration => document.documentElement.style;

describe('system insets', () => {
    beforeEach(() => {
        platform.android = true;
        platform.native = true;
        platform.name = 'android';
        statusBar.getInfo.mockReset();
        keyboard.addListener.mockReset();
        root().removeProperty('--status-bar-native-height');
        root().removeProperty('--keyboard-height-native');
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('publishes the status bar height on Android', async () => {
        statusBar.getInfo.mockResolvedValue({ visible: true, height: 48 });
        await syncStatusBarHeight();
        expect(root().getPropertyValue('--status-bar-native-height')).toBe('48px');
    });

    it('publishes 0 while the status bar is hidden, so a stale portrait height does not linger', async () => {
        root().setProperty('--status-bar-native-height', '48px');
        statusBar.getInfo.mockResolvedValue({ visible: false, height: 24 });
        await syncStatusBarHeight();
        expect(root().getPropertyValue('--status-bar-native-height')).toBe('0px');
    });

    it('leaves iOS to env()', async () => {
        platform.android = false;
        await syncStatusBarHeight();
        expect(statusBar.getInfo).not.toHaveBeenCalled();
        expect(watchStatusBarHeight()).toBeTypeOf('function');
    });

    it('re-reads the height after a rotation, and again once the insets settle', async () => {
        vi.useFakeTimers();
        statusBar.getInfo.mockResolvedValue({ visible: true, height: 24 });
        const stop = watchStatusBarHeight();

        window.dispatchEvent(new Event('resize'));
        await vi.advanceTimersByTimeAsync(200);
        expect(statusBar.getInfo).toHaveBeenCalledTimes(1);
        expect(root().getPropertyValue('--status-bar-native-height')).toBe('24px');

        await vi.advanceTimersByTimeAsync(600);
        expect(statusBar.getInfo).toHaveBeenCalledTimes(2);

        stop();
        window.dispatchEvent(new Event('resize'));
        await vi.advanceTimersByTimeAsync(1000);
        expect(statusBar.getInfo).toHaveBeenCalledTimes(2);
    });

    it('publishes the keyboard height while it shows and clears it when it hides', async () => {
        const handlers: Record<string, (info?: { keyboardHeight: number }) => void> = {};
        keyboard.addListener.mockImplementation(async (name: string, fn: (info?: { keyboardHeight: number }) => void) => {
            handlers[name] = fn;
            return { remove: vi.fn() };
        });

        const stop = await watchKeyboardHeight();
        handlers.keyboardWillShow({ keyboardHeight: 212 });
        expect(root().getPropertyValue('--keyboard-height-native')).toBe('212px');
        expect(document.documentElement.dataset.keyboard).toBe('open');
        handlers.keyboardWillHide();
        expect(root().getPropertyValue('--keyboard-height-native')).toBe('0px');
        expect(document.documentElement.dataset.keyboard).toBeUndefined();

        handlers.keyboardWillShow({ keyboardHeight: 212 });
        stop();
        expect(root().getPropertyValue('--keyboard-height-native')).toBe('0px');
    });

    it('removes the first keyboard listener when the second cannot be registered', async () => {
        const remove = vi.fn();
        keyboard.addListener
            .mockResolvedValueOnce({ remove })
            .mockRejectedValueOnce(new Error('no keyboard'));

        await expect(watchKeyboardHeight()).rejects.toThrow('no keyboard');
        expect(remove).toHaveBeenCalledTimes(1);
    });

    it('publishes the native platform on <html>', () => {
        platform.name = 'ios';
        publishPlatform();
        expect(document.documentElement.dataset.platform).toBe('ios');

        platform.name = 'android';
        publishPlatform();
        expect(document.documentElement.dataset.platform).toBe('android');
    });

    it('tells iOS from Android on the web by the user agent', () => {
        platform.name = 'web';
        const agent = vi.spyOn(navigator, 'userAgent', 'get');

        agent.mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1');
        publishPlatform();
        expect(document.documentElement.dataset.platform).toBe('ios');

        agent.mockReturnValue('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126.0 Mobile');
        publishPlatform();
        expect(document.documentElement.dataset.platform).toBe('android');

        agent.mockReturnValue('Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0');
        publishPlatform();
        expect(document.documentElement.dataset.platform).toBe('web');

        agent.mockRestore();
    });

    it('does not touch the keyboard plugin on the web', async () => {
        platform.native = false;
        await watchKeyboardHeight();
        expect(keyboard.addListener).not.toHaveBeenCalled();
    });
});
