import { boardColumnRules } from '../stores/modules/board-column-rules.ts';
import type { ColumnRuleBlock, ColumnRuleColumn } from '../stores/modules/board-column-rules.ts';
import type { EventExtensionEvent } from '../stores/modules/event-tabs.ts';

/**
 * The block of the first rule of a plugin that refuses to move the Event to the Column, undefined when the move is allowed.
 * Made before the required Forms of the Column are asked for
 */
export function blockingRule(
    to: ColumnRuleColumn & { metadata?: Record<string, unknown> },
    event: EventExtensionEvent,
    from?: ColumnRuleColumn,
): Promise<ColumnRuleBlock | undefined> {
    return boardColumnRules.check(to, event, from);
}
