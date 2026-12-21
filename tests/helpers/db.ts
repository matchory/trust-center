import { createHash } from 'node:crypto';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { outboundEmail, subscriptionManageToken } from '../../src/lib/server/db/schema';
import type { Db } from '../../src/lib/server/db';

/**
 * Drizzle wraps driver errors: `message` is only `Failed query: <sql> params: …`,
 * so asserting on it matches the statement text rather than the database's
 * complaint — and passes whenever the phrase happens to appear in the SQL or a
 * bound parameter. The Postgres message is on `cause`.
 */
export async function rejectionCause(query: PromiseLike<unknown>): Promise<string> {
	try {
		await query;
	} catch (error) {
		const wrapped = error as Error & { cause?: Error };
		return wrapped.cause?.message ?? wrapped.message;
	}
	throw new Error('expected the query to be rejected, but it succeeded');
}

/**
 * The link out of the newest queued mail of one template. Filtered by template,
 * not just by recipient: a spec that queues several kinds of mail to one address
 * would otherwise silently follow the wrong link the moment the order changes.
 */
export async function lastMailUrl(db: Db, to: string, template: string): Promise<string> {
	const [row] = await db
		.select({ payload: outboundEmail.payload })
		.from(outboundEmail)
		.where(and(eq(outboundEmail.to, to), eq(outboundEmail.template, template)))
		.orderBy(desc(outboundEmail.createdAt));
	if (!row) throw new Error(`no ${template} mail queued for ${to}`);
	const payload = row.payload as { url?: string };
	if (!payload.url) throw new Error(`${template} mail carried no url`);
	return payload.url;
}

/** A manage link for a seeded subscription, stored as the product stores one: its digest. */
export async function seedManageToken(
	db: Db,
	subscriptionId: string,
	token: string
): Promise<void> {
	const tokenHash = createHash('sha256').update(token).digest('hex');
	await db.insert(subscriptionManageToken).values({ subscriptionId, tokenHash });
}

/**
 * Deletes, when called, every mail queued since this was: the decision, the
 * invitation, verification and the rest queue their mail in their own
 * transaction, and a `pending` row left behind is claimed by the next file's
 * `drainOutbox` as work of its own (CLAUDE.md, "A leftover row is a leftover
 * action"). Files run one at a time, so what was queued since is this file's.
 */
export async function queuedMailCleanup(db: Db): Promise<() => Promise<void>> {
	const rows = (await db.execute(sql`SELECT now()::text AS since`)) as unknown as {
		since: string;
	}[];
	const since = new Date(rows[0]!.since);
	return async () => {
		await db.delete(outboundEmail).where(gte(outboundEmail.createdAt, since));
	};
}
