import { xml2js } from 'xml-js';
import type { Element } from 'xml-js';
import type {
    Checklist,
    ChecklistColumn,
    ChecklistDetails,
    ChecklistTask,
    ColumnType,
    TaskStatus,
} from './types.js';

/**
 * XML <-> JSON for TAK Server's ExCheck API.
 *
 * Element names and their order follow the JAXB classes of the TAK Server
 * (`com.bbn.marti.excheck.checklist.*`, `propOrder`). The server reads elements in any order,
 * the order is kept so the documents match what the server itself stores.
 */

const STATUSES: ReadonlyArray<string> = ['Pending', 'Complete', 'Complete (late)', 'Late'];
const COLUMN_TYPES: ReadonlyArray<string> = ['ShortString', 'LongString', 'Integer', 'ActualTime', 'RelativeTime', 'List'];

export class ExCheckXMLError extends Error {}

function root(xml: string): Element {
    let doc: Element;
    try {
        doc = xml2js(xml, { compact: false }) as Element;
    } catch (err) {
        throw new ExCheckXMLError(`Unreadable XML: ${err instanceof Error ? err.message : String(err)}`);
    }
    const top = (doc.elements || []).find(el => el.type === 'element');
    if (!top) throw new ExCheckXMLError('Empty XML document');

    // The parser accepts a document that stops part way, so a cut-off answer must be told apart here
    const end = xml.trimEnd();
    const closed = top.elements?.length ? end.endsWith(`</${top.name}>`) : end.endsWith('/>') || end.endsWith(`</${top.name}>`);
    if (!closed) throw new ExCheckXMLError('The XML document is cut off');
    return top;
}

function kids(el: Element | undefined, name: string): Array<Element> {
    return (el?.elements || []).filter(child => child.type === 'element' && child.name === name);
}

function kid(el: Element | undefined, name: string): Element | undefined {
    return kids(el, name)[0];
}

/** Text of an element, undefined when the element is absent */
function text(el: Element | undefined): string | undefined {
    if (!el) return undefined;
    return (el.elements || [])
        .filter(child => child.type === 'text' || child.type === 'cdata')
        .map(child => String(child.type === 'cdata' ? child.cdata : child.text))
        .join('');
}

function str(el: Element | undefined, name: string, fallback = ''): string {
    return text(kid(el, name)) ?? fallback;
}

/** An optional element. The server writes a single space for a blank one (a task made from a CSV has notes of ' '), which is none */
function opt(el: Element | undefined, name: string): string | undefined {
    const value = text(kid(el, name));
    return value === undefined || value.trim() === '' ? undefined : value;
}

function num(el: Element | undefined, name: string): number {
    const value = Number(str(el, name, '0'));
    return Number.isFinite(value) ? Math.trunc(value) : 0;
}

function bool(el: Element | undefined, name: string): boolean {
    return str(el, name, 'false').trim().toLowerCase() === 'true';
}

function parseDetails(el: Element | undefined): ChecklistDetails {
    return {
        uid: str(el, 'uid'),
        name: str(el, 'name'),
        description: str(el, 'description'),
        startTime: str(el, 'startTime'),
        templateName: str(el, 'templateName'),
        creatorUid: str(el, 'creatorUid'),
        creatorCallsign: str(el, 'creatorCallsign'),
        missions: kids(kid(el, 'missions'), 'mission').map(m => text(m) ?? '').filter(Boolean),
    };
}

function parseColumn(el: Element): ChecklistColumn {
    const type = str(el, 'columnType', 'ShortString');
    return {
        name: str(el, 'columnName'),
        type: (COLUMN_TYPES.includes(type) ? type : 'ShortString') as ColumnType,
        width: num(el, 'columnWidth'),
        bgColor: str(el, 'columnBgColor'),
        textColor: str(el, 'columnTextColor'),
        editable: bool(el, 'columnEditable'),
        items: kids(el, 'columnItems').map(i => text(i) ?? ''),
    };
}

function parseTaskElement(el: Element): ChecklistTask {
    const status = opt(el, 'status');
    const task: ChecklistTask = {
        uid: str(el, 'uid'),
        number: num(el, 'number'),
        lineBreak: bool(el, 'lineBreak'),
        bgColor: str(el, 'bgColor'),
        // The server writes a single space for a blank value, which XML parsing drops
        values: kids(el, 'value').map((v) => {
            const value = text(v) ?? '';
            return value.trim() === '' ? '' : value;
        }),
    };
    if (status !== undefined) {
        // An unknown status is kept out of the typed model rather than passed to the browser
        if (STATUSES.includes(status)) task.status = status as TaskStatus;
    }
    const lineBreakText = opt(el, 'lineBreakText');
    if (lineBreakText !== undefined) task.lineBreakText = lineBreakText;
    const customStatus = opt(el, 'customStatus');
    if (customStatus !== undefined) task.customStatus = customStatus;
    const completeBy = opt(el, 'completeBy');
    if (completeBy !== undefined) task.completeBy = completeBy;
    const completeDTG = opt(el, 'completeDTG');
    if (completeDTG !== undefined) task.completeDTG = completeDTG;
    const notes = opt(el, 'notes');
    if (notes !== undefined) task.notes = notes;
    const dueRelativeTime = opt(el, 'dueRelativeTime');
    if (dueRelativeTime !== undefined) task.dueRelativeTime = dueRelativeTime;
    const dueDTG = opt(el, 'dueDTG');
    if (dueDTG !== undefined) task.dueDTG = dueDTG;
    return task;
}

/** A `<checklist>` document: a template or a running checklist */
export function parseChecklist(xml: string): Checklist {
    const top = root(xml);
    if (top.name !== 'checklist') throw new ExCheckXMLError(`Expected a checklist, got <${top.name}>`);
    return {
        details: parseDetails(kid(top, 'checklistDetails')),
        columns: kids(kid(top, 'checklistColumns'), 'checklistColumn').map(parseColumn),
        tasks: kids(kid(top, 'checklistTasks'), 'checklistTask').map(parseTaskElement),
    };
}

/** A `<checklistTask>` document */
export function parseTask(xml: string): ChecklistTask {
    const top = root(xml);
    if (top.name !== 'checklistTask') throw new ExCheckXMLError(`Expected a checklistTask, got <${top.name}>`);
    return parseTaskElement(top);
}

/** The `<checklists>` document of `GET /excheck/checklist/active`: details only */
export function parseActive(xml: string): Array<ChecklistDetails> {
    const top = root(xml);
    if (top.name !== 'checklists') throw new ExCheckXMLError(`Expected checklists, got <${top.name}>`);
    return kids(top, 'checklist').map(c => parseDetails(kid(c, 'checklistDetails')));
}

export function escapeXML(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        // XML 1.0 cannot carry most control characters, even escaped
        // oxlint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

function el(name: string, value: string | number | boolean | undefined, indent: string): string {
    if (value === undefined) return '';
    return `${indent}<${name}>${escapeXML(String(value))}</${name}>\n`;
}

function buildDetails(d: ChecklistDetails, indent: string): string {
    const inner = indent + '    ';
    let out = `${indent}<checklistDetails>\n`;
    out += el('name', d.name, inner);
    out += el('uid', d.uid, inner);
    out += el('description', d.description, inner);
    out += el('startTime', d.startTime, inner);
    out += el('templateName', d.templateName, inner);
    out += el('creatorUid', d.creatorUid, inner);
    out += el('creatorCallsign', d.creatorCallsign, inner);
    if (d.missions.length) {
        out += `${inner}<missions>\n`;
        for (const mission of d.missions) out += el('mission', mission, inner + '    ');
        out += `${inner}</missions>\n`;
    }
    out += `${indent}</checklistDetails>\n`;
    return out;
}

function buildColumn(c: ChecklistColumn, indent: string): string {
    const inner = indent + '    ';
    let out = `${indent}<checklistColumn>\n`;
    out += el('columnName', c.name, inner);
    out += el('columnType', c.type, inner);
    out += el('columnWidth', c.width, inner);
    out += el('columnBgColor', c.bgColor, inner);
    out += el('columnTextColor', c.textColor, inner);
    out += el('columnEditable', c.editable, inner);
    for (const item of c.items) out += el('columnItems', item, inner);
    out += `${indent}</checklistColumn>\n`;
    return out;
}

function buildTaskBody(t: ChecklistTask, indent: string): string {
    let out = '';
    out += el('lineBreak', t.lineBreak, indent);
    out += el('bgColor', t.bgColor, indent);
    out += el('number', t.number, indent);
    out += el('uid', t.uid, indent);
    // The server writes a single space for a blank value so the element survives
    for (const value of t.values) out += el('value', value === '' ? ' ' : value, indent);
    out += el('status', t.status, indent);
    out += el('customStatus', t.customStatus, indent);
    out += el('completeBy', t.completeBy, indent);
    out += el('completeDTG', t.completeDTG, indent);
    out += el('notes', t.notes, indent);
    out += el('dueRelativeTime', t.dueRelativeTime, indent);
    out += el('dueDTG', t.dueDTG, indent);
    out += el('lineBreakText', t.lineBreakText, indent);
    return out;
}

const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export function buildChecklist(checklist: Checklist): string {
    let out = `${HEADER}<checklist>\n`;
    out += buildDetails(checklist.details, '    ');
    out += '    <checklistColumns>\n';
    for (const column of checklist.columns) out += buildColumn(column, '        ');
    out += '    </checklistColumns>\n';
    out += '    <checklistTasks>\n';
    for (const task of checklist.tasks) {
        out += `        <checklistTask>\n${buildTaskBody(task, '            ')}        </checklistTask>\n`;
    }
    out += '    </checklistTasks>\n';
    out += '</checklist>\n';
    return out;
}

export function buildTask(task: ChecklistTask): string {
    return `${HEADER}<checklistTask>\n${buildTaskBody(task, '    ')}</checklistTask>\n`;
}
