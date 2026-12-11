import { describe, expect, it, vi } from 'vitest';
import { RadialPlaceItemManager } from './radial.ts';
const item = (key: string) => ({ key, label: key, icon: '<path />', onClick: vi.fn() });
describe('RadialPlaceItemManager', () => {
    it('replaces an item with the same key and removes by key', () => {
        const items = new RadialPlaceItemManager();
        items.add(item('a'));
        items.add(item('b'));
        const again = item('a');
        items.add(again);
        expect(items.items.value.map((i) => i.key)).toEqual(['b', 'a']);
        expect(items.find('a')?.onClick).toBe(again.onClick);
        items.remove('b');
        expect(items.items.value.map((i) => i.key)).toEqual(['a']);
        expect(items.find('b')).toBeUndefined();
    });
});
