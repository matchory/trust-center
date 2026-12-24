import type postgres from 'postgres';
import { createHash } from 'node:crypto';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { outboundEmail, subscriptionManageToken } from '../../src/lib/server/db/schema';
import type { Db } from '../../src/lib/server/db';

/** Drizzle's own `message` is the SQL and its parameters; Postgres's is on `cause`. */
export async function rejectionCause(query: PromiseLike<unknown>): Promise<string> {
	try {
		await query;
	} catch (error) {
		const wrapped = error as Error & { cause?: Error };
		return wrapped.cause?.message ?? wrapped.message;
	}
	throw new Error('expected the query to be rejected, but it succeeded');
}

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

export async function seedManageToken(
	db: Db,
	subscriptionId: string,
	token: string
): Promise<void> {
	const tokenHash = createHash('sha256').update(token).digest('hex');
	await db.insert(subscriptionManageToken).values({ subscriptionId, tokenHash });
}

/** Deletes the mail queued since: a `pending` row left behind is claimed by the next file's `drainOutbox`. */
export async function queuedMailCleanup(db: Db): Promise<() => Promise<void>> {
	const rows = (await db.execute(sql`SELECT now()::text AS since`)) as unknown as {
		since: string;
	}[];
	const since = new Date(rows[0]!.since);
	return async () => {
		await db.delete(outboundEmail).where(gte(outboundEmail.createdAt, since));
	};
}

class Undo extends Error {}

/** postgres.js commits a callback that returns, so this ends it with a throw of its own. */
export async function rolledBack<T>(
	sql: postgres.Sql,
	run: (tx: postgres.TransactionSql) => Promise<T>
): Promise<T> {
	let result: { value: T } | undefined;
	await sql
		.begin(async (tx) => {
			result = { value: await run(tx) };
			throw new Undo();
		})
		.catch((error: unknown) => {
			if (!(error instanceof Undo)) throw error;
		});
	return result!.value;
}
