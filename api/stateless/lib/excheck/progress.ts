import type { Checklist, ChecklistProgress } from './types.js';

/**
 * Counts for a checklist card: how many tasks there are, how many are done and how many are overdue.
 *
 * A task is overdue when it is not done and either carries the `Late` status or has an absolute due
 * time (`dueDTG`) that has passed. `dueRelativeTime` is not used: how the clients write it relative to
 * the start of the checklist has not been confirmed against a real client.
 */
export function progressOf(checklist: Checklist, now: Date = new Date()): ChecklistProgress {
    let total = 0;
    let done = 0;
    let overdue = 0;

    for (const task of checklist.tasks) {
        if (task.lineBreak) continue;
        total++;

        if (task.status === 'Complete' || task.status === 'Complete (late)') {
            done++;
            continue;
        }

        const due = task.dueDTG ? Date.parse(task.dueDTG) : NaN;
        if (task.status === 'Late' || (!Number.isNaN(due) && due < now.getTime())) overdue++;
    }

    return {
        uid: checklist.details.uid,
        name: checklist.details.name,
        total,
        done,
        overdue,
        read: now.toISOString(),
        missions: [...checklist.details.missions],
    };
}
