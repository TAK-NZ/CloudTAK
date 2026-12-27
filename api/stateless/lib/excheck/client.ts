import { randomUUID } from 'node:crypto';
import Err from '@openaddresses/batch-error';
import type { TAKAPI } from '@tak-ps/node-tak';
import type { Checklist, ChecklistDetails, ChecklistTask, TemplateListItem } from './types.js';
import { buildChecklist, buildTask, parseActive, parseChecklist, parseTask, ExCheckXMLError } from './xml.js';

/** Role a checklist's mission gives users who join it without being invited */
export type DefaultRole = 'MISSION_OWNER' | 'MISSION_SUBSCRIBER' | 'MISSION_READONLY_SUBSCRIBER';

type RequestOptions = {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    query?: Record<string, string | undefined>;
    body?: string;
    contentType?: string;
};

/**
 * What `TAKAPI.fetch(..., raw = true)` returns for a certificate login: a status, headers and body readers, but not
 * the `ok` or `statusText` of a fetch Response
 */
type RawResponse = {
    status: number;
    text(): Promise<string>;
};

const BASE = '/Marti/api/excheck';

/**
 * Client for TAK Server's ExCheck API (`/Marti/api/excheck`), which is what the ExCheck plugins of
 * ATAK and WinTAK talk to. It speaks the server's XML and returns the typed JSON model of `types.ts`.
 *
 * `clientUid` and `callsign` are the identity the TAK Server records for changes. Callers set them from the
 * signed-in user's profile and never from the browser.
 *
 * It uses `TAKAPI.fetch` directly, as it was written before node-tak had an ExCheck client. node-tak has
 * one since 12.44.0 (`api.ExCheck`), which names the fields of its data differently and lacks the channel,
 * template list and Data Sync calls here, so moving to it would mean converting what the relay returns.
 */
export default class ExCheckClient {
    api: TAKAPI;
    clientUid: string;
    callsign: string;
    /** The CloudTAK user, for what is kept about a template here. Not sent to the TAK Server */
    username: string;
    constructor(api: TAKAPI, identity: { clientUid: string; callsign: string; username?: string }) {
        this.api = api;
        this.clientUid = identity.clientUid;
        this.callsign = identity.callsign;
        this.username = identity.username ?? '';
    }

    /** Turn a TAK Server failure into an error that does not carry the server's HTML error page */
    static failure(status: number, what: string): Err {
        if (status === 404) return new Err(404, null, `${what} was not found on the TAK Server`);
        if (status === 400) return new Err(400, null, `The TAK Server did not accept ${what}`);
        if (status === 401 || status === 403) return new Err(403, null, `The TAK Server refused ${what}`);
        return new Err(502, null, `The TAK Server could not complete ${what}`);
    }

    async request(path: string, what: string, opts: RequestOptions = {}): Promise<{ status: number; body: string }> {
        const url = new URL(`${BASE}${path}`, this.api.url);
        url.searchParams.set('clientUid', this.clientUid);
        for (const [key, value] of Object.entries(opts.query || {})) {
            if (value !== undefined) url.searchParams.set(key, value);
        }

        const headers: Record<string, string> = {};
        if (opts.contentType) headers['Content-Type'] = opts.contentType;

        const res = await this.api.fetch(url, {
            method: opts.method || 'GET',
            headers,
            body: opts.body,
        }, true) as RawResponse;

        const body = await res.text();
        if (res.status < 200 || res.status >= 300) throw ExCheckClient.failure(res.status, what);
        return { status: res.status, body };
    }

    /** Run a parser over a TAK Server answer, reporting what is unreadable as a bad gateway */
    static parsed<T>(what: string, parse: () => T): T {
        try {
            return parse();
        } catch (err) {
            if (err instanceof ExCheckXMLError) throw new Err(502, null, `The TAK Server answered ${what} with something that could not be read`);
            throw err;
        }
    }

    // --- Checklists ---------------------------------------------------------------------------------

    /** Checklists the user can see: details only, no columns or tasks */
    async active(): Promise<Array<ChecklistDetails>> {
        const res = await this.request('/checklist/active', 'the list of checklists');
        return ExCheckClient.parsed('the list of checklists', () => parseActive(res.body));
    }

    async checklist(uid: string): Promise<Checklist> {
        const res = await this.request(`/checklist/${encodeURIComponent(uid)}`, 'the checklist');
        return ExCheckClient.parsed('the checklist', () => parseChecklist(res.body));
    }

    /** Start a checklist from a template. The TAK Server gives the checklist and each of its tasks a new UID */
    async start(template: string, opts: { name: string; description: string; startTime: string; defaultRole?: DefaultRole }): Promise<Checklist> {
        const res = await this.request(`/${encodeURIComponent(template)}/start`, 'the template', {
            method: 'POST',
            query: {
                callsign: this.callsign,
                name: opts.name,
                description: opts.description,
                startTime: opts.startTime,
                defaultRole: opts.defaultRole,
            },
        });
        return ExCheckClient.parsed('the new checklist', () => parseChecklist(res.body));
    }

    /**
     * Create a checklist from a full definition, without a template. A checklist that already exists is
     * updated instead: tasks are added, changed or removed to match
     */
    async create(checklist: Checklist, defaultRole?: DefaultRole): Promise<string> {
        const res = await this.request('/checklist', 'the checklist', {
            method: 'POST',
            query: { defaultRole },
            contentType: 'application/xml',
            body: buildChecklist(checklist),
        });
        return res.body.trim();
    }

    /**
     * A Data Sync by name: its GUID, and the UIDs of the checklists linked to it. The TAK Server keeps those links as external data of
     * the Data Sync, which is more reliable than the list of active checklists: that list shows the version of the checklist's header
     * that is linked to the checklist's Mission, and the TAK Server does not link the newer version it saves when a Data Sync is added
     */
    async dataSync(name: string): Promise<{ guid: string; name: string; checklists: string[] }> {
        const mission = await this.missionByName(name, 'the Data Sync');
        const external = (mission.externalData ?? []) as Array<{ id?: unknown; tool?: unknown }>;
        return {
            guid: mission.guid,
            name: mission.name,
            checklists: external
                .filter(data => data.tool === 'ExCheck' && typeof data.id === 'string')
                .map(data => String(data.id)),
        };
    }

    /** The channels (groups) of a checklist: the ones that can see it */
    async channels(uid: string): Promise<string[]> {
        const mission = await this.missionByName(uid, 'the checklist');
        const groups = mission.groups as string | string[] | undefined;
        if (!groups) return [];
        return Array.isArray(groups) ? groups : [groups];
    }

    /**
     * Set the channels of a checklist. The ExCheck API takes the channels of the request, which are all of the user's, so a
     * checklist is started in all of them and narrowed with this. The Mission API changes the Mission and the documents that are
     * linked to it.
     *
     * Changing the channels of a Mission needs the role of its owner, which the TAK Server takes from the token of the owner's
     * subscription. Without that token it answers 200 and changes nothing, so the token is sent and the result is read back.
     * A task that is saved later is stored with the channels of whoever saved it (see the README)
     */
    async setChannels(uid: string, channels: string[]): Promise<void> {
        // By the GUID: node-tak reads a name that looks like a UUID as a GUID, so it is given the real one
        const mission = await this.missionByName(uid, 'the checklist');
        const token = await this.ownerToken(uid);
        if (!token) throw new Err(403, null, 'Only the owner of a checklist can change its channels');

        await this.api.Mission.update(mission.guid, { group: channels }, { token });

        const now = await this.channels(uid);
        if (now.length !== channels.length || !channels.every(channel => now.includes(channel))) {
            throw new Err(403, null, 'The TAK Server did not change the channels of the checklist. Only its owner can');
        }
    }

    /** The token of the user's own subscription to a checklist, which carries the user's role there. None when the user has no subscription */
    private async ownerToken(uid: string): Promise<string | undefined> {
        const url = new URL(`/Marti/api/missions/${encodeURIComponent(uid)}/subscription`, this.api.url);
        url.searchParams.set('uid', this.clientUid);
        try {
            const answer = await this.api.fetch(url, { method: 'GET' }) as { data?: unknown };
            const data = (Array.isArray(answer.data) ? answer.data[0] : answer.data) as { token?: unknown } | undefined;
            return typeof data?.token === 'string' && data.token ? data.token : undefined;
        } catch (err) {
            if (err instanceof Err && err.status === 404) return undefined;
            throw err;
        }
    }

    /**
     * A Mission by its name. node-tak takes any name that looks like a UUID for a GUID and asks for `/missions/guid/<name>`, and the
     * Mission of a checklist is named with the checklist's UID, so that would never find it. The name is asked for directly
     */
    private async missionByName(name: string, what: string): Promise<{
        guid: string;
        name: string;
        groups?: string | string[];
        externalData?: unknown[];
    }> {
        const url = new URL(`/Marti/api/missions/${encodeURIComponent(name.trim())}`, this.api.url);
        let answer: { data?: Array<Record<string, unknown>> };
        try {
            answer = await this.api.fetch(url, { method: 'GET' }) as { data?: Array<Record<string, unknown>> };
        } catch (err) {
            if (err instanceof Err && err.status === 404) throw ExCheckClient.failure(404, what);
            throw err;
        }

        const mission = answer.data?.[0];
        if (!mission || typeof mission.guid !== 'string' || typeof mission.name !== 'string') throw ExCheckClient.failure(404, what);
        return mission as { guid: string; name: string; groups?: string | string[]; externalData?: unknown[] };
    }

    /** Stop a checklist. The TAK Server deletes the checklist and its tasks, and keeps no archive */
    async stop(uid: string): Promise<void> {
        await this.request(`/${encodeURIComponent(uid)}/stop`, 'the checklist', { method: 'POST' });
    }

    /** Add or replace a task. The TAK Server keeps the whole task as sent, the last write wins */
    async putTask(checklist: string, task: ChecklistTask): Promise<{ created: boolean }> {
        const res = await this.request(`/checklist/${encodeURIComponent(checklist)}/task/${encodeURIComponent(task.uid)}`, 'the task', {
            method: 'PUT',
            contentType: 'application/xml',
            body: buildTask(task),
        });
        return { created: res.status === 201 };
    }

    async task(checklist: string, uid: string): Promise<ChecklistTask> {
        const res = await this.request(`/checklist/${encodeURIComponent(checklist)}/task/${encodeURIComponent(uid)}`, 'the task');
        return ExCheckClient.parsed('the task', () => parseTask(res.body));
    }

    async deleteTask(checklist: string, uid: string): Promise<void> {
        await this.request(`/checklist/${encodeURIComponent(checklist)}/task/${encodeURIComponent(uid)}`, 'the task', { method: 'DELETE' });
    }

    /**
     * Link a checklist to a Data Sync. The TAK Server lists the checklist in the Data Sync and tells its subscribers
     * when a task changes. A checklist is registered with one Data Sync at a time: linking it to a second moves it
     */
    async link(checklist: string, mission: string, password?: string): Promise<void> {
        await this.request(`/checklist/${encodeURIComponent(checklist)}/mission/${encodeURIComponent(mission)}`, 'the checklist', {
            method: 'PUT',
            query: { password },
        });
    }

    async unlink(checklist: string, mission: string): Promise<void> {
        await this.request(`/checklist/${encodeURIComponent(checklist)}/mission/${encodeURIComponent(mission)}`, 'the checklist', { method: 'DELETE' });
    }

    // --- Templates ----------------------------------------------------------------------------------

    /**
     * Templates the user can see. TAK Server has no list endpoint for them: they are the contents of the
     * `exchecktemplates` mission, which is what its own ExCheck page reads
     */
    async templates(): Promise<Array<TemplateListItem>> {
        const url = new URL('/Marti/api/missions/exchecktemplates', this.api.url);
        const res = await this.api.fetch(url, { method: 'GET' }, true) as RawResponse;
        const text = await res.text();
        if (res.status < 200 || res.status >= 300) throw ExCheckClient.failure(res.status, 'the list of templates');

        let body: unknown;
        try {
            body = JSON.parse(text);
        } catch {
            throw new Err(502, null, 'The TAK Server answered the list of templates with something that could not be read');
        }

        return await this.readable(templateItems(body));
    }

    /**
     * The templates the user can open. The Mission that lists the templates names every template to every user, whatever channels
     * its file is in (checked on a TAK Server 5.9: a user in none of a template's channels is told of it, and then gets a 500 when
     * opening it and a 404 when starting from it). Each is asked for, a few at a time, and one that is refused is left out. Anything
     * else, such as the server being slow, leaves it in the list
     */
    private async readable(items: Array<TemplateListItem>): Promise<Array<TemplateListItem>> {
        const keep = items.map(() => true);
        let next = 0;
        const worker = async (): Promise<void> => {
            for (let i = next++; i < items.length; i = next++) {
                try {
                    const url = new URL(`${BASE}/template/${encodeURIComponent(items[i].uid)}`, this.api.url);
                    url.searchParams.set('clientUid', this.clientUid);
                    const res = await this.api.fetch(url, { method: 'GET' }, true) as RawResponse;
                    await res.text();
                    if (res.status === 404 || res.status === 500) keep[i] = false;
                } catch {
                    // Not known to be refused
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
        return items.filter((_, i) => keep[i]);
    }

    async template(uid: string): Promise<Checklist> {
        const res = await this.request(`/template/${encodeURIComponent(uid)}`, 'the template');
        return ExCheckClient.parsed('the template', () => parseChecklist(res.body));
    }

    /** Create a template from a full definition. A template that exists is refused by the TAK Server */
    async createTemplate(template: Checklist): Promise<string> {
        const res = await this.request('/template', 'the template', {
            method: 'POST',
            query: { callsign: this.callsign },
            contentType: 'application/xml',
            body: buildChecklist(template),
        });
        return res.body.trim();
    }

    /**
     * Create a template from CSV: row 1 holds the column names, row 2 the format of each column and every
     * row after it is a task. The TAK Server reads it, so a CSV it cannot read is refused here first
     */
    async createTemplateFromCSV(csv: string, opts: { name: string; description: string }): Promise<string> {
        const rows = csv.replace(/\r/g, '').split('\n').filter((row, i) => i < 2 || row.length > 0);
        if (rows.length < 3) throw new Err(400, null, 'A template CSV needs a row of column names, a row of column formats and at least one task');

        const res = await this.request('/template', 'the template', {
            method: 'POST',
            query: { callsign: this.callsign, name: opts.name, description: opts.description },
            contentType: 'text/csv',
            body: csv,
        });
        return res.body.trim();
    }

    /**
     * Create a template from CSV that only the given channels can see. The TAK Server reads the CSV and only its ExCheck API does that,
     * which makes the template visible to all of the user's channels. So it is made there, read back, stored again in the chosen
     * channels under a new UID and then deleted from the first place, which takes a moment. The name, description and channels are
     * checked before anything is made, and the first template is deleted again when the second cannot be stored
     */
    async createTemplateFromCSVInChannels(csv: string, opts: { name: string; description: string }, channels: string[]): Promise<string> {
        for (const [what, value] of [['name', opts.name], ['description', opts.description]]) {
            if (!ExCheckClient.UPLOAD_SAFE.test(value)) {
                throw new Err(400, null, `The ${what} "${value}" has characters that a template in chosen channels cannot have. It can have letters, digits, spaces and . ( ) ! = @ # $ & ^ * _ - + [ ] { } : , / | \\`);
            }
        }
        const first = await this.createTemplateFromCSV(csv, opts);
        let uid: string;
        try {
            const read = await this.template(first);
            uid = await this.createTemplateInChannels({
                ...read,
                details: { ...read.details, uid: randomUUID(), name: opts.name, description: opts.description, creatorUid: this.clientUid, creatorCallsign: this.callsign },
            }, channels);
        } catch (err) {
            await this.deleteTemplate(first).catch(() => undefined);
            throw err;
        }
        try {
            await this.deleteTemplate(first);
        } catch (err) {
            console.error(`not ok - could not delete the template ${first} that the CSV was first read into:`, err);
            throw new Err(502, null, 'The template was stored in the chosen channels, but the copy that was made first in all of your channels could not be deleted. Delete the template with the same name that you did not choose channels for');
        }
        return uid;
    }
    /**
     * What the TAK Server's file upload accepts in a name, description, callsign or channel: letters, digits, spaces and
     * . ( ) ! = @ # $ & ^ * _ - + [ ] { } : , / | \\. The template of the ExCheck API is not checked this way
     */
    static readonly UPLOAD_SAFE = /^[\p{L}\p{N}\w\s.()!=@#$&^*_\-+[\]{}:,./|\\]*$/u;

    /**
     * Create a template that only the given channels can see. The ExCheck API makes a template visible to all of the user's
     * channels and cannot be told otherwise, so this does what it does with the TAK Server's other APIs: the template is stored
     * as a file with the channels (the file upload takes them and checks that the user is in each), then added to the Mission
     * that lists the templates. The file is removed again when it cannot be added
     */
    async createTemplateInChannels(template: Checklist, channels: string[]): Promise<string> {
        const { name, description } = template.details;
        for (const [what, value] of [['name', name], ['description', description], ['callsign', this.callsign], ...channels.map(c => ['channel', c])]) {
            if (!ExCheckClient.UPLOAD_SAFE.test(value)) {
                throw new Err(400, null, `The ${what} "${value}" has characters that a template in chosen channels cannot have. It can have letters, digits, spaces and . ( ) ! = @ # $ & ^ * _ - + [ ] { } : , / | \\`);
            }
        }
        // A single value of a list is read as a comma separated list, so a channel with a comma could not be told apart
        if (channels.length === 1 && channels[0].includes(',')) throw new Err(400, null, `The channel "${channels[0]}" has a comma, which a template in a chosen channel cannot have`);

        const uid = template.details.uid || randomUUID();
        const xml = buildChecklist({
            ...template,
            details: { ...template.details, uid, templateName: name },
            // The TAK Server gives a task with no UID one, and a task needs it
            tasks: template.tasks.map(task => task.uid ? task : { ...task, uid: randomUUID() }),
        });

        // The file, with the metadata the ExCheck API gives its own templates
        const upload = new URL('/Marti/sync/upload', this.api.url);
        for (const [key, value] of [
            ['Name', uid],
            ['UID', uid],
            ['DownloadPath', `${uid}.xml`],
            ['MIMEType', 'application/xml'],
            ['Tool', 'ExCheck'],
            ['CreatorUid', this.clientUid],
        ]) upload.searchParams.append(key, value);
        for (const keyword of [name, description, this.callsign]) upload.searchParams.append('Keywords', keyword);
        for (const channel of channels) upload.searchParams.append('Groups', channel);

        const stored = await this.api.fetch(upload, { method: 'POST', headers: { 'Content-Type': 'application/xml' }, body: xml }, true) as RawResponse;
        const storedBody = await stored.text();
        if (stored.status < 200 || stored.status >= 300) throw ExCheckClient.failure(stored.status, 'the template file');

        let hash: unknown;
        try {
            const metadata = JSON.parse(storedBody) as Record<string, unknown>;
            hash = metadata.Hash ?? metadata.hash;
        } catch {
            // Reported below
        }
        if (typeof hash !== 'string' || !/^[0-9a-fA-F]+$/.test(hash)) throw new Err(502, null, 'The TAK Server stored the template but did not say how to find it');

        // The list of templates
        const attach = new URL('/Marti/api/missions/exchecktemplates/contents', this.api.url);
        attach.searchParams.set('creatorUid', this.clientUid);
        const added = await this.api.fetch(attach, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ hashes: [hash] }),
        }, true) as RawResponse;
        await added.text();
        if (added.status < 200 || added.status >= 300) {
            await this.removeFile(hash);
            throw ExCheckClient.failure(added.status, 'the list of templates');
        }

        return uid;
    }

    /** Remove a file from the TAK Server's file store by its hash, for a file that was stored and could not be used. Best effort */
    private async removeFile(hash: string): Promise<void> {
        try {
            const url = new URL('/Marti/sync/delete', this.api.url);
            url.searchParams.set('hash', hash);
            const res = await this.api.fetch(url, { method: 'DELETE' }, true) as RawResponse;
            await res.text();
        } catch (err) {
            console.error(`not ok - could not remove the template file ${hash} after it could not be listed:`, err);
        }
    }

    async deleteTemplate(uid: string): Promise<void> {
        await this.request(`/template/${encodeURIComponent(uid)}`, 'the template', { method: 'DELETE' });
    }

    async putTemplateTask(template: string, task: ChecklistTask): Promise<{ created: boolean }> {
        const res = await this.request(`/template/${encodeURIComponent(template)}/task/${encodeURIComponent(task.uid)}`, 'the template task', {
            method: 'PUT',
            contentType: 'application/xml',
            body: buildTask(task),
        });
        return { created: res.status === 201 };
    }

    async deleteTemplateTask(template: string, uid: string): Promise<void> {
        await this.request(`/template/${encodeURIComponent(template)}/task/${encodeURIComponent(uid)}`, 'the template task', { method: 'DELETE' });
    }
}

type MissionContent = {
    timestamp?: string;
    creatorUid?: string;
    data?: {
        uid?: string;
        name?: string;
        keywords?: Array<string>;
        submissionTime?: string;
        submitter?: string;
    };
};

/**
 * Templates from the `exchecktemplates` mission. A template that was edited is stored again under the same UID,
 * so the newest entry of each UID is the one that counts. Keywords hold the name, the description and the
 * creator's callsign, in that order.
 */
export function templateItems(body: unknown): Array<TemplateListItem> {
    const missions = (body as { data?: Array<{ contents?: Array<MissionContent> }> } | null)?.data;
    const contents = Array.isArray(missions) ? (missions[0]?.contents || []) : [];

    const byUid = new Map<string, TemplateListItem & { at: number }>();
    for (const content of contents) {
        const data = content.data;
        if (!data || !data.uid) continue;

        const keywords = Array.isArray(data.keywords) ? data.keywords : [];
        const created = data.submissionTime || content.timestamp || '';
        const at = Date.parse(created);
        const known = byUid.get(data.uid);
        if (known && !(Number.isNaN(at) ? false : at >= known.at)) continue;

        byUid.set(data.uid, {
            uid: data.uid,
            name: keywords[0] || data.name || data.uid,
            description: keywords[1] || '',
            creator: keywords[2] || data.submitter || content.creatorUid || '',
            created,
            at: Number.isNaN(at) ? 0 : at,
        });
    }

    return Array.from(byUid.values())
        .sort((a, b) => b.at - a.at)
        .map(({ at: _at, ...item }) => item);
}
