import { markRaw, ref } from 'vue';
import type { Component, Ref } from 'vue';

export type DrawToolConfig = {
    /** Unique identifier. Lower case letters, digits, `-` and `_` */
    key: string;
    /** The name in the list, which the search box filters on */
    label: string;
    /** Icon component shown before the label */
    icon: Component;
    /** Runs when the tool is tapped */
    action: () => void;
};

/** Tools the app has itself, which a plugin cannot take over */
const RESERVED = [
    'coordinate', 'event', 'quick_pic', 'range', 'range_rings', 'point', 'line', 'polygon', 'rectangle', 'circle', 'sector', 'lasso', 'import',
];
const KEY = /^[a-z0-9][a-z0-9_-]*$/;

/**
 * Plugin tools in the Drawing Tools list, after the app's own
 */
export class DrawToolManager {
    tools: Ref<DrawToolConfig[]> = ref([]);

    /** Add a tool, replacing any tool with the same key. A key that is reserved or not safe is refused */
    add(tool: DrawToolConfig): void {
        if (RESERVED.includes(tool.key) || !KEY.test(tool.key)) {
            console.warn(`Failed to add drawing tool, '${tool.key}' is not an allowed key`);
            return;
        }
        this.tools.value = [
            ...this.tools.value.filter((t) => t.key !== tool.key),
            {
                ...tool,
                icon: markRaw(tool.icon),
                // A plugin that throws when its tool is tapped breaks nothing else
                action: () => {
                    try {
                        tool.action();
                    } catch (err) {
                        console.warn(`Drawing tool '${tool.key}' failed`, err);
                    }
                },
            },
        ];
    }

    remove(key: string): void {
        this.tools.value = this.tools.value.filter((t) => t.key !== key);
    }
}

export const drawTools = new DrawToolManager();
