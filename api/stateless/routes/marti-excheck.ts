import { Type, type Static } from '@sinclair/typebox';
import { randomUUID } from 'node:crypto';
import Schema from '@openaddresses/batch-schema';
import { eq, inArray } from 'drizzle-orm';
import Err from '@openaddresses/batch-error';
import { StandardResponse } from '../../common/types.js';
import Auth from '../../common/auth.js';
import { ExCheckTemplateChannel } from '../../common/schema.js';
import TAKServerControl, { profileUid, profileCallsign } from '../../common/control/takserver.js';
import type ConfigStateless from '../config.js';
import ExCheckClient from '../lib/excheck/client.js';
import { progressOf } from '../lib/excheck/progress.js';
import {
    Checklist,
    ChecklistDetails,
    ChecklistProgress,
    ChecklistTask,
    TemplateListItem,
} from '../lib/excheck/types.js';

const Uid = Type.String({ minLength: 1, maxLength: 200 });

const DefaultRole = Type.Union([
    Type.Literal('MISSION_OWNER'),
    Type.Literal('MISSION_SUBSCRIBER'),
    Type.Literal('MISSION_READONLY_SUBSCRIBER'),
], {
    description: 'Role of users who join the checklist without being invited. Access to a checklist follows the user\'s channels',
});

const Created = Type.Object({
    created: Type.Boolean({ description: 'False when an existing task was replaced' }),
});

/**
 * Relay for TAK Server's ExCheck API (execution checklists), the one ATAK's and WinTAK's ExCheck plugins use.
 *
 * Requests go out on the signed-in user's TAK connection, so what a user sees follows their channels. The TAK
 * client UID and callsign recorded for a change are the user's own, set here and never taken from the request.
 * Only users can call these routes, not Layer or Connection tokens.
 */
export default async function router(schema: Schema, config: ConfigStateless) {
    const takserver = new TAKServerControl(config);

    // Checklists are private to the user's channels
    schema.router.use('/marti/excheck', (_req, res, next) => {
        res.setHeader('Cache-Control', 'no-store');
        next();
    });

    async function exchecker(req: Parameters<typeof Auth.as_profile>[1]): Promise<ExCheckClient> {
        const profile = await Auth.as_profile(config, req);
        const api = await takserver.withAuth(profile.auth);

        return new ExCheckClient(api, {
            clientUid: profileUid(profile.username),
            callsign: await profileCallsign(config, profile.username),
            username: profile.username,
        });
    }
    /** Keep the channels a template was stored in: the TAK Server does not say which channels a file is in */
    async function keepChannels(uid: string, username: string, channels: string[]): Promise<void> {
        await config.pg.insert(ExCheckTemplateChannel)
            .values({ uid, username, channels })
            .onConflictDoUpdate({ target: ExCheckTemplateChannel.uid, set: { username, channels } });
    }

    /** A task in the body of a request for a UID in the path: they must agree, and a blank UID takes the path's */
    function taskFor(path: string, task: Static<typeof ChecklistTask>): Static<typeof ChecklistTask> {
        if (task.uid && task.uid !== path) throw new Err(400, null, 'The task UID in the body does not match the one in the path');
        return { ...task, uid: path };
    }

    // --- Checklists -----------------------------------------------------------------------------------

    await schema.get('/marti/excheck/checklist', {
        name: 'List Checklists',
        group: 'MartiExCheck',
        description: 'List the active ExCheck checklists the user can see, without their columns and tasks',
        res: Type.Object({
            total: Type.Integer(),
            items: Type.Array(ChecklistDetails),
        }),
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const items = await (await exchecker(req)).active();
            res.json({ total: items.length, items });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.post('/marti/excheck/checklist', {
        name: 'Create Checklist',
        group: 'MartiExCheck',
        description: `
            Create a checklist from a full definition, without a template.
            A checklist that already exists is updated instead: tasks are added, changed or removed to match
        `,
        body: Type.Object({
            checklist: Checklist,
            defaultRole: Type.Optional(DefaultRole),
        }),
        res: Type.Object({
            uid: Type.String(),
        }),
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const client = await exchecker(req);
            const checklist = req.body.checklist;
            const uid = await client.create({
                ...checklist,
                details: {
                    ...checklist.details,
                    uid: checklist.details.uid || randomUUID(),
                    creatorUid: client.clientUid,
                    creatorCallsign: client.callsign,
                },
            }, req.body.defaultRole);
            res.json({ uid });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/marti/excheck/checklist/:checklist', {
        name: 'Get Checklist',
        group: 'MartiExCheck',
        description: 'Get a checklist with its columns and the latest version of each task',
        params: Type.Object({ checklist: Uid }),
        res: Checklist,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            res.json(await (await exchecker(req)).checklist(req.params.checklist));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/marti/excheck/checklist/:checklist/progress', {
        name: 'Get Checklist Progress',
        group: 'MartiExCheck',
        description: `
            How far a checklist has got: tasks, tasks done and tasks overdue, for a card or a list.
            The TAK Server answers a checklist with one lookup per task, so ask when a board or list is shown, not on a timer
        `,
        params: Type.Object({ checklist: Uid }),
        res: ChecklistProgress,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const checklist = await (await exchecker(req)).checklist(req.params.checklist);
            res.json(progressOf(checklist));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/marti/excheck/checklist/:checklist/channels', {
        name: 'Get Checklist Channels',
        group: 'MartiExCheck',
        description: 'The channels that can see a checklist',
        params: Type.Object({ checklist: Uid }),
        res: Type.Object({ channels: Type.Array(Type.String()) }),
        security: Auth.security(),
    }, async (req, res) => {
        try {
            res.json({ channels: await (await exchecker(req)).channels(req.params.checklist) });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.put('/marti/excheck/checklist/:checklist/channels', {
        name: 'Set Checklist Channels',
        group: 'MartiExCheck',
        description: 'Set the channels that can see a checklist. Only its owner can, and only to channels the user is in',
        params: Type.Object({ checklist: Uid }),
        body: Type.Object({
            channels: Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { minItems: 1, maxItems: 50, uniqueItems: true }),
        }),
        res: Type.Object({ channels: Type.Array(Type.String()) }),
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const client = await exchecker(req);
            await client.setChannels(req.params.checklist, req.body.channels);
            res.json({ channels: await client.channels(req.params.checklist) });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/marti/excheck/datasync/:name', {
        name: 'Get Data Sync Checklists',
        group: 'MartiExCheck',
        description: 'A Data Sync by name: its GUID, which opens it in the app, and the UIDs of the checklists linked to it',
        params: Type.Object({ name: Type.String({ minLength: 1, maxLength: 200 }) }),
        res: Type.Object({
            guid: Type.String(),
            name: Type.String(),
            checklists: Type.Array(Type.String()),
        }),
        security: Auth.security(),
    }, async (req, res) => {
        try {
            res.json(await (await exchecker(req)).dataSync(req.params.name));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.delete('/marti/excheck/checklist/:checklist', {
        name: 'Stop Checklist',
        group: 'MartiExCheck',
        description: 'Stop a checklist. The TAK Server deletes the checklist, its tasks and its subscriptions and keeps no archive. A Data Sync it was linked to keeps its entry',
        params: Type.Object({ checklist: Uid }),
        res: StandardResponse,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            await (await exchecker(req)).stop(req.params.checklist);
            res.json({ status: 200, message: 'Checklist Stopped' });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.put('/marti/excheck/checklist/:checklist/task/:task', {
        name: 'Put Checklist Task',
        group: 'MartiExCheck',
        description: `
            Add a task to a checklist or replace one. The TAK Server keeps the whole task as sent, so send the task as it was
            read with the change made, and the last write wins. Subscribers of the checklist are told of the change
        `,
        params: Type.Object({ checklist: Uid, task: Uid }),
        body: ChecklistTask,
        res: Created,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const task = taskFor(req.params.task, req.body);
            res.json(await (await exchecker(req)).putTask(req.params.checklist, task));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/marti/excheck/checklist/:checklist/task/:task', {
        name: 'Get Checklist Task',
        group: 'MartiExCheck',
        description: 'Get the latest version of a task',
        params: Type.Object({ checklist: Uid, task: Uid }),
        res: ChecklistTask,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            res.json(await (await exchecker(req)).task(req.params.checklist, req.params.task));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.delete('/marti/excheck/checklist/:checklist/task/:task', {
        name: 'Delete Checklist Task',
        group: 'MartiExCheck',
        description: 'Remove a task from a checklist',
        params: Type.Object({ checklist: Uid, task: Uid }),
        res: StandardResponse,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            await (await exchecker(req)).deleteTask(req.params.checklist, req.params.task);
            res.json({ status: 200, message: 'Task Deleted' });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.put('/marti/excheck/checklist/:checklist/mission/:mission', {
        name: 'Link Checklist',
        group: 'MartiExCheck',
        description: `
            Link a checklist to a Data Sync, which then lists it and tells its subscribers when a task changes.
            A checklist is registered with one Data Sync at a time, so linking it to a second one moves it
        `,
        params: Type.Object({ checklist: Uid, mission: Type.String({ minLength: 1, maxLength: 255 }) }),
        body: Type.Object({
            password: Type.Optional(Type.String({ description: 'Password of the Data Sync, when it has one' })),
        }),
        res: StandardResponse,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            await (await exchecker(req)).link(req.params.checklist, req.params.mission, req.body.password);
            res.json({ status: 200, message: 'Checklist Linked' });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.delete('/marti/excheck/checklist/:checklist/mission/:mission', {
        name: 'Unlink Checklist',
        group: 'MartiExCheck',
        description: 'Remove the link between a checklist and a Data Sync',
        params: Type.Object({ checklist: Uid, mission: Type.String({ minLength: 1, maxLength: 255 }) }),
        res: StandardResponse,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            await (await exchecker(req)).unlink(req.params.checklist, req.params.mission);
            res.json({ status: 200, message: 'Checklist Unlinked' });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    // --- Templates ------------------------------------------------------------------------------------

    await schema.get('/marti/excheck/template', {
        name: 'List Checklist Templates',
        group: 'MartiExCheck',
        description: 'List the checklist templates the user can see, newest first',
        res: Type.Object({
            total: Type.Integer(),
            items: Type.Array(TemplateListItem),
        }),
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const found = await (await exchecker(req)).templates();
            const kept = found.length
                ? await config.pg.select().from(ExCheckTemplateChannel).where(inArray(ExCheckTemplateChannel.uid, found.map(t => t.uid)))
                : [];
            const channels = new Map(kept.map(row => [row.uid, row.channels]));
            const items = found.map(item => channels.has(item.uid) ? { ...item, channels: channels.get(item.uid) } : item);
            res.json({ total: items.length, items });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.post('/marti/excheck/template', {
        name: 'Create Checklist Template',
        group: 'MartiExCheck',
        description: 'Create a template from a full definition. A template that exists cannot be created again, save a new one instead',
        body: Type.Object({
            template: Checklist,
            channels: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
                minItems: 1,
                maxItems: 50,
                uniqueItems: true,
                description: 'The channels that can see the template, ones the user is in. Without it the template is visible to all of the user\'s channels. The TAK Server\'s file upload is used for this, which allows only letters, digits, spaces and some punctuation in the name, description and channels',
            })),
        }),
        res: Type.Object({
            uid: Type.String(),
        }),
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const client = await exchecker(req);
            const template = req.body.template;
            const made = {
                ...template,
                details: {
                    ...template.details,
                    uid: template.details.uid || randomUUID(),
                    creatorUid: client.clientUid,
                    creatorCallsign: client.callsign,
                },
            };
            const uid = req.body.channels
                ? await client.createTemplateInChannels(made, req.body.channels)
                : await client.createTemplate(made);
            if (req.body.channels) await keepChannels(uid, client.username, req.body.channels);
            res.json({ uid });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.post('/marti/excheck/template/csv', {
        name: 'Create Checklist Template from CSV',
        group: 'MartiExCheck',
        description: `
            Create a template from CSV. Row 1 holds the column names and row 2 the format of each column
            (\`type=\`, \`width=\`, \`bgcolor=\`, \`textcolor=\`, \`editable=\`, joined with \`|\`), and every row after it is a task.
            The first cell of a task row can hold \`break=true\` or \`bgcolor=\`. A column named Notes becomes the task's notes
        `,
        body: Type.Object({
            csv: Type.String({ minLength: 1, maxLength: 2_000_000 }),
            name: Type.String({ minLength: 1, maxLength: 200 }),
            description: Type.String({ default: '', maxLength: 2000 }),
            channels: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
                minItems: 1,
                maxItems: 50,
                uniqueItems: true,
                description: 'The channels that can see the template, ones the user is in. Without it the template is visible to all of the user\'s channels. The TAK Server reads the CSV only through its ExCheck API, so the template is made there first, then stored again in these channels and the first one deleted',
            })),
        }),
        res: Type.Object({
            uid: Type.String(),
        }),
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const client = await exchecker(req);
            const opts = { name: req.body.name, description: req.body.description };
            const uid = req.body.channels
                ? await client.createTemplateFromCSVInChannels(req.body.csv, opts, req.body.channels)
                : await client.createTemplateFromCSV(req.body.csv, opts);
            if (req.body.channels) await keepChannels(uid, client.username, req.body.channels);
            res.json({ uid });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/marti/excheck/template/:template', {
        name: 'Get Checklist Template',
        group: 'MartiExCheck',
        description: 'Get a template with its columns and tasks',
        params: Type.Object({ template: Uid }),
        res: Checklist,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            res.json(await (await exchecker(req)).template(req.params.template));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/marti/excheck/template/:template/channels', {
        name: 'Get Checklist Template Channels',
        group: 'MartiExCheck',
        description: 'The channels a template was stored in, when it was made here. The TAK Server does not say which channels a file is in, so a template made in ATAK, WinTAK or before this was kept has none listed. Only for a template the user can open',
        params: Type.Object({ template: Uid }),
        res: Type.Object({
            channels: Type.Optional(Type.Array(Type.String())),
        }),
        security: Auth.security(),
    }, async (req, res) => {
        try {
            // The TAK Server refuses a template the user cannot open, which keeps the channels from anyone else
            await (await exchecker(req)).template(req.params.template);
            const rows = await config.pg.select().from(ExCheckTemplateChannel).where(eq(ExCheckTemplateChannel.uid, req.params.template));
            res.json(rows.length ? { channels: rows[0].channels } : {});
        } catch (err) {
            Err.respond(err, res);
        }
    });
    await schema.delete('/marti/excheck/template/:template', {
        name: 'Delete Checklist Template',
        group: 'MartiExCheck',
        description: 'Delete a template. Checklists started from it keep their own copy',
        params: Type.Object({ template: Uid }),
        res: StandardResponse,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            await (await exchecker(req)).deleteTemplate(req.params.template);
            await config.pg.delete(ExCheckTemplateChannel).where(eq(ExCheckTemplateChannel.uid, req.params.template));
            res.json({ status: 200, message: 'Template Deleted' });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.post('/marti/excheck/template/:template/start', {
        name: 'Start Checklist',
        group: 'MartiExCheck',
        description: 'Start a checklist from a template. The user is subscribed to it as its owner',
        params: Type.Object({ template: Uid }),
        body: Type.Object({
            name: Type.String({ minLength: 1, maxLength: 200 }),
            description: Type.String({ default: '', maxLength: 2000 }),
            startTime: Type.Optional(Type.String({ format: 'date-time', description: 'Defaults to now' })),
            defaultRole: Type.Optional(DefaultRole),
            channels: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
                minItems: 1,
                maxItems: 50,
                uniqueItems: true,
                description: 'The channels that can see the checklist. The ExCheck API makes it visible to all of the user\'s channels, so it is narrowed to these straight after it is started, and stopped again when that fails. Without it the checklist stays in all of them',
            })),
        }),
        res: Checklist,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const client = await exchecker(req);
            const checklist = await client.start(req.params.template, {
                name: req.body.name,
                description: req.body.description,
                startTime: req.body.startTime ?? new Date().toISOString(),
                defaultRole: req.body.defaultRole,
            });

            if (req.body.channels) {
                try {
                    await client.setChannels(checklist.details.uid, req.body.channels);
                } catch (err) {
                    // Left as it is it would be visible to all of the user's channels, which is not what was asked for
                    try {
                        await client.stop(checklist.details.uid);
                    } catch (stopErr) {
                        console.error(`not ok - could not stop checklist ${checklist.details.uid} after its channels failed:`, stopErr);
                    }
                    throw err;
                }
            }

            res.json(checklist);
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.put('/marti/excheck/template/:template/task/:task', {
        name: 'Put Checklist Template Task',
        group: 'MartiExCheck',
        description: 'Add a task to a template or replace one. A template\'s name, description and columns cannot be changed this way',
        params: Type.Object({ template: Uid, task: Uid }),
        body: ChecklistTask,
        res: Created,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            const task = taskFor(req.params.task, req.body);
            res.json(await (await exchecker(req)).putTemplateTask(req.params.template, task));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.delete('/marti/excheck/template/:template/task/:task', {
        name: 'Delete Checklist Template Task',
        group: 'MartiExCheck',
        description: 'Remove a task from a template',
        params: Type.Object({ template: Uid, task: Uid }),
        res: StandardResponse,
        security: Auth.security(),
    }, async (req, res) => {
        try {
            await (await exchecker(req)).deleteTemplateTask(req.params.template, req.params.task);
            res.json({ status: 200, message: 'Template Task Deleted' });
        } catch (err) {
            Err.respond(err, res);
        }
    });
}
