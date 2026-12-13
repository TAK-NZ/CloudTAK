import { Type, type Static } from '@sinclair/typebox';

/**
 * The checklist model of TAK Server's ExCheck API (`/Marti/api/excheck`) as JSON.
 *
 * TAK Server speaks XML (JAXB classes `com.bbn.marti.excheck.checklist.*`); the field names here are
 * the camelCase names of the XML elements without their `checklist`/`column` prefixes. `xml.ts` maps
 * between the two. Status strings are the exact values the TAK Server and its clients use.
 */

export const TaskStatus = Type.Union([
    Type.Literal('Pending'),
    Type.Literal('Complete'),
    Type.Literal('Complete (late)'),
    Type.Literal('Late'),
], {
    description: 'Status of a task - the strings are the ones ATAK, WinTAK and TAK Server use',
});

export const ColumnType = Type.Union([
    Type.Literal('ShortString'),
    Type.Literal('LongString'),
    Type.Literal('Integer'),
    Type.Literal('ActualTime'),
    Type.Literal('RelativeTime'),
    Type.Literal('List'),
]);

export const ChecklistColumn = Type.Object({
    name: Type.String({ maxLength: 200 }),
    type: ColumnType,
    width: Type.Integer({ default: 0 }),
    bgColor: Type.String({ default: '' }),
    textColor: Type.String({ default: '' }),
    editable: Type.Boolean({ default: false }),
    items: Type.Array(Type.String({ maxLength: 500 }), { default: [], maxItems: 500, description: 'Choices of a List column' }),
});

export const ChecklistTask = Type.Object({
    uid: Type.String({ description: 'Task UID. Empty for a new task in a template or a checklist that is being created' }),
    number: Type.Integer({ default: 0, description: 'Position of the task in the checklist' }),
    lineBreak: Type.Boolean({ default: false, description: 'A heading row that groups the tasks after it, with `lineBreakText` as its text' }),
    lineBreakText: Type.Optional(Type.String({ maxLength: 500 })),
    bgColor: Type.String({ default: '' }),
    values: Type.Array(Type.String({ maxLength: 5000 }), { maxItems: 50, description: 'One value per column, in column order' }),
    status: Type.Optional(TaskStatus),
    customStatus: Type.Optional(Type.String()),
    completeBy: Type.Optional(Type.String({ description: 'Callsign of the user who completed the task' })),
    completeDTG: Type.Optional(Type.String({ description: 'When the task was completed, ISO 8601' })),
    notes: Type.Optional(Type.String({ maxLength: 10000 })),
    dueRelativeTime: Type.Optional(Type.String({ description: 'Due time relative to the start of the checklist, as the clients write it' })),
    dueDTG: Type.Optional(Type.String({ description: 'Due time, ISO 8601' })),
});

export const ChecklistDetails = Type.Object({
    uid: Type.String({ description: 'UID of the checklist or template. Empty for a new template or checklist' }),
    name: Type.String({ maxLength: 200 }),
    description: Type.String({ default: '', maxLength: 2000 }),
    startTime: Type.String({ default: '', description: 'When the checklist was started, ISO 8601. Empty for a template' }),
    templateName: Type.String({ default: '' }),
    creatorUid: Type.String({ default: '' }),
    creatorCallsign: Type.String({ default: '' }),
    missions: Type.Array(Type.String({ maxLength: 255 }), { default: [], maxItems: 100, description: 'Names of the Data Syncs the checklist is linked to' }),
});

export const Checklist = Type.Object({
    details: ChecklistDetails,
    columns: Type.Array(ChecklistColumn, { maxItems: 50 }),
    tasks: Type.Array(ChecklistTask, { maxItems: 2000 }),
});

export const ChecklistProgress = Type.Object({
    uid: Type.String(),
    name: Type.String(),
    total: Type.Integer({ description: 'Tasks, not counting heading rows' }),
    done: Type.Integer({ description: 'Tasks that are Complete or Complete (late)' }),
    overdue: Type.Integer({ description: 'Open tasks that are Late or whose due time has passed' }),
    read: Type.String({ description: 'When the TAK Server was read, ISO 8601' }),
    missions: Type.Array(Type.String(), { description: 'The Data Syncs the checklist is linked to, as the checklist itself says. The list of active checklists can be behind on this' }),
});

export const TemplateListItem = Type.Object({
    uid: Type.String(),
    name: Type.String(),
    description: Type.String(),
    creator: Type.String(),
    created: Type.String(),
    channels: Type.Optional(Type.Array(Type.String(), {
        description: 'The channels the template was stored in, when it was made here. A template made elsewhere has none listed: the TAK Server does not say which channels a file is in',
    })),
});
export type TaskStatus = Static<typeof TaskStatus>;
export type ColumnType = Static<typeof ColumnType>;
export type ChecklistColumn = Static<typeof ChecklistColumn>;
export type ChecklistTask = Static<typeof ChecklistTask>;
export type ChecklistDetails = Static<typeof ChecklistDetails>;
export type Checklist = Static<typeof Checklist>;
export type ChecklistProgress = Static<typeof ChecklistProgress>;
export type TemplateListItem = Static<typeof TemplateListItem>;
