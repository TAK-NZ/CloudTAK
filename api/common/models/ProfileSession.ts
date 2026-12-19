import Modeler from '@openaddresses/batch-generic';
import type { GenericListInput } from '@openaddresses/batch-generic';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { sql, eq, and, ne, inArray, isNotNull, asc, desc } from 'drizzle-orm';
import { ProfileSession } from '../schema.js';

export default class ProfileSessionModel extends Modeler<typeof ProfileSession> {
    constructor(
        pool: PostgresJsDatabase<Record<string, unknown>>,
    ) {
        super(pool, ProfileSession);
    }

    /**
     * When the session was last used: it is refreshed every time the app starts or its token runs out, so
     * `last_refreshed` is the last time, and a session that was never refreshed was last used when it was made
     */
    get lastUsed() {
        return sql<string>`COALESCE(${this.generic.last_refreshed}, ${this.generic.created})`;
    }

    /**
     * List the sessions of a user. `sort: 'last_used'` is not a column and orders by `lastUsed`, a plain
     * sort on `last_refreshed` would put the sessions that were never refreshed first in a descending order
     */
    async listFor(username: string, query: Omit<GenericListInput, 'where'> = {}) {
        const where = eq(this.generic.username, username);
        if (query.sort !== 'last_used') return await this.list({ ...query, where });

        const order = query.order === 'desc' ? desc : asc;
        const limit = query.limit || 10;
        const rows = await this.readPool.select({
            count: sql<string>`count(*) OVER()`.as('count'),
            generic: this.generic,
        }).from(this.generic)
            .where(where)
            .orderBy(order(this.lastUsed), desc(this.generic.created))
            .limit(limit)
            .offset((query.page || 0) * limit);

        if (!rows.length) return { total: 0, items: [] };
        return {
            total: parseInt(rows[0].count),
            items: rows.map((row) => row.generic),
        };
    }

    async idsFor(username: string): Promise<string[]> {
        const sessions = await this.pool.select({ id: this.generic.id })
            .from(this.generic)
            .where(eq(this.generic.username, username));

        return sessions.map(session => session.id);
    }

    async deleteMany(ids: string[]): Promise<void> {
        await this.pool.delete(this.generic).where(inArray(this.generic.id, ids));
    }

    /**
     * Register the device of a session for push notifications - a device token belongs to one session
     */
    async setPush(id: string, token: string): Promise<void> {
        await this.pool.transaction(async (tx) => {
            await tx.update(this.generic)
                .set({ push_token: null })
                .where(and(eq(this.generic.push_token, token), ne(this.generic.id, id)));

            await tx.update(this.generic)
                .set({ push_token: token })
                .where(eq(this.generic.id, id));
        });
    }

    async clearPush(token: string): Promise<void> {
        await this.pool.update(this.generic)
            .set({ push_token: null })
            .where(eq(this.generic.push_token, token));
    }

    /**
     * Device tokens of the sessions of a user that can still be refreshed
     */
    async pushTokens(username: string): Promise<string[]> {
        const sessions = await this.pool.select({ token: this.generic.push_token })
            .from(this.generic)
            .where(and(
                eq(this.generic.username, username),
                isNotNull(this.generic.push_token),
                sql`${this.generic.refresh_expires} > Now()`,
            ));

        return sessions.map(session => session.token).filter((token): token is string => !!token);
    }

    async byRefresh(hash: string) {
        const [session] = await this.pool.select({
            id: this.generic.id,
            username: this.generic.username,
            created: this.generic.created,
            user_agent: this.generic.user_agent,
            expired: sql<boolean>`${this.generic.refresh_expires} IS NULL OR ${this.generic.refresh_expires} < Now()`,
        })
            .from(this.generic)
            .where(eq(this.generic.refresh_hash, hash))
            .limit(1);

        return session;
    }

    /**
     * Find the session that most recently rotated away from a refresh token
     *
     * @param hash - Hash of the superseded refresh token
     * @param graceSecs - Seconds after a rotation during which the session is reported as recent
     */
    async byPreviousRefresh(hash: string, graceSecs: number) {
        const [session] = await this.pool.select({
            id: this.generic.id,
            recent: sql<boolean>`${this.generic.last_refreshed} > Now() - make_interval(secs => ${graceSecs})`,
        })
            .from(this.generic)
            .where(eq(this.generic.refresh_previous_hash, hash))
            .limit(1);

        return session;
    }
}
