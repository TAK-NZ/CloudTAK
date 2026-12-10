import { beforeEach, describe, expect, it, vi } from 'vitest';

const messaging = vi.hoisted(() => ({
    getDeliveredNotifications: vi.fn(),
    removeDeliveredNotifications: vi.fn(async () => undefined),
}));
const platform = vi.hoisted(() => ({ android: true }));

vi.mock('@capacitor-firebase/messaging', () => ({
    FirebaseMessaging: messaging,
    Importance: {},
    Visibility: {},
}));
vi.mock('../../utils/capacitor.ts', () => ({
    isNativePlatform: () => true,
    isAndroidPlatform: () => platform.android,
}));

const { BrowserNotificationPermission } = await import('./notification.ts');

function make() {
    const context = { permissions: { notification: 'granted' }, setPermissionStatus: vi.fn() };
    return new BrowserNotificationPermission(context as never);
}

const ROOM = '3f0c6a0e-0000-4000-8000-000000000001';

describe('removeDelivered', () => {
    beforeEach(() => {
        platform.android = true;
        messaging.getDeliveredNotifications.mockReset();
        messaging.removeDeliveredNotifications.mockClear();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    it('removes only the notifications tagged with the thread', async () => {
        messaging.getDeliveredNotifications.mockResolvedValue({
            notifications: [
                { id: '0', tag: ROOM, title: 'ALPHA' },
                { id: '0', tag: 'other-room', title: 'BRAVO' },
                { id: '7', title: 'Location sharing' },
            ],
        });

        await make().removeDelivered(ROOM);

        expect(messaging.removeDeliveredNotifications).toHaveBeenCalledTimes(1);
        expect(messaging.removeDeliveredNotifications).toHaveBeenCalledWith({
            notifications: [{ id: '0', tag: ROOM, title: 'ALPHA' }],
        });
    });

    it('removes nothing when no notification carries the tag', async () => {
        messaging.getDeliveredNotifications.mockResolvedValue({
            notifications: [{ id: '7', title: 'Location sharing' }],
        });

        await make().removeDelivered(ROOM);

        expect(messaging.removeDeliveredNotifications).not.toHaveBeenCalled();
    });

    it('does nothing off Android or without a tag', async () => {
        platform.android = false;
        await make().removeDelivered(ROOM);
        platform.android = true;
        await make().removeDelivered('');

        expect(messaging.getDeliveredNotifications).not.toHaveBeenCalled();
    });

    it('does not throw when the plugin fails', async () => {
        messaging.getDeliveredNotifications.mockRejectedValue(new Error('no plugin'));

        await expect(make().removeDelivered(ROOM)).resolves.toBeUndefined();
    });
});
