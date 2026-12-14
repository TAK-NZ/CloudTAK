import { markRaw, ref } from 'vue';
import type { Component, Ref } from 'vue';
import type { EventExtensionEvent } from './event-tabs.ts';

/** A Column of an Event Board, as a rule sees it */
export type ColumnRuleColumn = {
    id: string;
    name: string;
};

/** Why a move is refused, and what to show the user: the component is drawn in a dialog with the given title */
export type ColumnRuleBlock = {
    title: string;
    /** Receives `event`, `column` (the Column the Event was moved to), `from` (the Column it came from) and the `props` below. It emits `close` to close the dialog */
    component: Component;
    props?: Record<string, unknown>;
};

export type ColumnRuleContext = {
    event: EventExtensionEvent;
    /** The Column the Event is in. Not set when the Event is not on the Board yet */
    from?: ColumnRuleColumn;
    to: ColumnRuleColumn;
    /** What the user set for the rule on the Column */
    setting: unknown;
};

export type ColumnRuleConfig = {
    /** Unique identifier. It is the key of the rule's setting in the metadata of the Column, so use lower case letters, digits and `-` */
    key: string;
    /** Edit control for the setting in the editor of a Column. It receives the setting as `modelValue` (undefined when the Column has none) and sends `update:modelValue`, with undefined to remove the setting */
    settings: Component;
    /**
     * Called when an Event is moved to a Column that has a setting for the rule. Answer with a block to refuse the move, or
     * nothing to allow it. A rule that throws allows the move, so a rule that cannot find out does not lock the Board. The check
     * is made by this app only: another client, or a person who edits the Board through the API, is not stopped
     */
    check: (context: ColumnRuleContext) => Promise<ColumnRuleBlock | undefined>;
};

const KEY = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Rules that plugins add to the Columns of the Event Board
 */
export class BoardColumnRuleManager {
    rules: Ref<ColumnRuleConfig[]> = ref([]);

    /** Add a rule, replacing any rule with the same key. A key that is not safe is refused */
    add(rule: ColumnRuleConfig): void {
        if (!KEY.test(rule.key)) {
            console.warn(`Failed to add Column rule, '${rule.key}' is not an allowed key`);
            return;
        }

        this.rules.value = [
            ...this.rules.value.filter((r) => r.key !== rule.key),
            { ...rule, settings: markRaw(rule.settings) },
        ];
    }

    remove(key: string): void {
        this.rules.value = this.rules.value.filter((r) => r.key !== key);
    }

    /**
     * The first block of the rules that have a setting on the Column, in the order the rules were added. Undefined when the
     * move is allowed
     */
    async check(
        to: ColumnRuleColumn & { metadata?: Record<string, unknown> },
        event: EventExtensionEvent,
        from?: ColumnRuleColumn,
    ): Promise<ColumnRuleBlock | undefined> {
        for (const rule of this.rules.value) {
            const setting = to.metadata?.[rule.key];
            if (setting === undefined || setting === null) continue;

            try {
                const block = await rule.check({ event, from: from && { id: from.id, name: from.name }, to: { id: to.id, name: to.name }, setting });
                if (block) return block;
            } catch (err) {
                console.warn(`Column rule '${rule.key}' failed to check`, err);
            }
        }

        return undefined;
    }
}

export const boardColumnRules = new BoardColumnRuleManager();
