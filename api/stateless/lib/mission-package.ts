import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Static } from '@sinclair/typebox';
import Err from '@openaddresses/batch-error';
import { CoTParser, DataPackage } from '@tak-ps/node-cot';
import type { Feature } from '@tak-ps/node-cot';
import type CoT from '@tak-ps/node-cot';
import type { TAKAPI } from '@tak-ps/node-tak';
import type { MissionOptions } from '@tak-ps/node-tak/lib/api/mission';
import S3 from '../../common/aws/s3.js';
import stream2buffer from './stream.js';
import { profileUid } from '../../common/control/takserver.js';
import type { HubClient } from '../../common/hub/index.js';
import { featureToCot } from '../../common/detail-extensions.js';

// TAK Server hands CoTs to its async messaging pipeline before responding,
// so mission membership is only visible on a subsequent read of the mission
const CONFIRM_DELAYS_MS = [0, 250, 500, 1000, 2000, 4000];

/**
 * The TAK connection CoTs are sent on: a profile username, or the id of a Connection for a Layer
 */
export type MissionStream = {
    hub: HubClient;
    connection: string | number;
};

export type MissionAttachment = {
    name: string;
    body: Buffer;
    uid: string;
};

export type ResolvedFeatures = {
    cots: CoT[];
    attachments: MissionAttachment[];
};

/**
 * Parse Features into CoTs and fetch the attachments they reference from S3
 */
export async function resolveFeatures(
    features: Array<Static<typeof Feature.InputFeature>>,
): Promise<ResolvedFeatures> {
    const cots: CoT[] = [];

    // Hash => CoT UID
    const attachmentMap: Map<string, string> = new Map();

    for (const feat of features) {
        const cot = await featureToCot(feat);
        cots.push(cot);

        for (const hash of feat.properties.attachments || []) {
            attachmentMap.set(hash, cot.uid());
        }
    }

    const attachments: MissionAttachment[] = [];

    for (const [hash, uid] of attachmentMap) {
        const attachment = await S3.list(`attachment/${hash}/`);
        if (attachment.length < 1 || !attachment[0].Key) continue;

        attachments.push({
            uid,
            name: path.parse(attachment[0].Key).base,
            body: await stream2buffer(await S3.get(attachment[0].Key)),
        });
    }

    return { cots, attachments };
}

/**
 * CoTs and files destined for a Mission
 *
 * CoTs are sent on the user's TAK stream with a `<marti><dest mission=".."/></marti>`, as ATAK does. TAK Server 5.9
 * puts a CoT that reaches it through the API (a Mission Package, or a PUT of its uid to the Mission) into the CoT
 * store and out to the subscribers but never adds it to the Mission: the messaging service skips that step for a
 * message that came from the API. Files are not affected by it, so they are still uploaded and attached to the
 * Mission directly, before the CoTs, and the rest of a Data Package (basemaps, assets) goes up as a Mission Package.
 */
export default class MissionPackage {
    pkg: DataPackage;
    cots: CoT[];
    attachments: MissionAttachment[];
    username: string;
    #finalized?: string;
    #hashes?: string[];
    #sent: Set<string> = new Set();

    private constructor(pkg: DataPackage, resolved: ResolvedFeatures, username: string) {
        this.pkg = pkg;
        this.username = username;
        this.cots = resolved.cots;
        this.attachments = resolved.attachments;
    }

    /**
     * @param resolved - The features to send. Their CoTs are sent on the TAK stream, not packaged
     * @param opts.username - The user sending them
     * @param opts.name - The name of the Mission Package that carries the files added to `pkg` by the caller
     */
    static async from(
        resolved: ResolvedFeatures,
        opts: {
            username: string;
            name?: string;
        },
    ): Promise<MissionPackage> {
        const id = crypto.randomUUID();
        const pkg = new DataPackage(id, opts.name || id);
        pkg.setEphemeral();

        return new MissionPackage(pkg, resolved, opts.username);
    }

    get uids(): string[] {
        return this.cots.map(cot => cot.uid());
    }

    /**
     * Send the files and CoTs to a Mission
     *
     * The sender must hold MISSION_WRITE on the Mission. TAK Server checks it for a Mission Package but not for a
     * CoT on the stream, so it is checked here
     */
    async upload(
        api: TAKAPI,
        guid: string,
        opts: Static<typeof MissionOptions>,
        stream: MissionStream,
    ): Promise<void> {
        if (this.cots.length) {
            const role = await api.Mission.role(guid, opts);
            if (!role.permissions.includes('MISSION_WRITE')) {
                throw new Err(403, null, 'You do not have permission to add to this Data Sync');
            }
        }

        if (!this.#hashes) {
            const hashes: string[] = [];

            for (const attachment of this.attachments) {
                const uploaded = await api.Files.upload({
                    name: attachment.name,
                    contentLength: attachment.body.length,
                    keywords: [],
                    creatorUid: this.username,
                }, attachment.body);

                hashes.push(uploaded.Hash);
            }

            this.#hashes = hashes;
        }

        if (this.#hashes.length) {
            await api.Mission.attachContents(guid, { hashes: this.#hashes }, opts);
        }

        // Only the files the caller added: the CoTs are not in the package
        if (this.pkg.contents.length) {
            if (!this.#finalized) this.#finalized = await this.pkg.finalize();

            // A non-empty response body lists conflicts and arrives with a 409, which node-tak throws
            await api.Mission.upload(
                guid,
                profileUid(this.username),
                fs.createReadStream(this.#finalized),
                opts,
            );
        }

        if (this.cots.length && !this.#sent.has(guid)) {
            const mission = await api.Mission.getGuid(guid, {}, opts);

            // The CoTs are copied, the caller may still package the originals
            const cots = this.cots.map((cot) => {
                const copy = CoTParser.from_xml(CoTParser.to_xml(cot));
                copy.addDest({ mission: mission.name });
                return copy;
            });

            await stream.hub.submitCots({
                connection: stream.connection,
                ensureProfile: typeof stream.connection === 'string',
                confirm: true,
                cots,
            });

            this.#sent.add(guid);
        }
    }

    /**
     * Poll the Mission until every CoT is listed
     *
     * @returns The UIDs of the CoTs confirmed by the TAK Server
     */
    async confirm(
        api: TAKAPI,
        guid: string,
        opts: Static<typeof MissionOptions>,
    ): Promise<string[]> {
        let missing = this.uids;

        for (const wait of CONFIRM_DELAYS_MS) {
            if (!missing.length) break;
            if (wait) await delay(wait);

            const mission = await api.Mission.get(guid, {}, opts);
            const confirmed = new Set(mission.uids.map(entry => (entry as { data?: unknown }).data));
            missing = missing.filter(uid => !confirmed.has(uid));
        }

        if (missing.length) {
            throw new Err(502, null, `TAK Server did not confirm CoT: ${missing.join(', ')}`);
        }

        return this.uids;
    }

    async destroy(): Promise<void> {
        await this.pkg.destroy();
    }
}
