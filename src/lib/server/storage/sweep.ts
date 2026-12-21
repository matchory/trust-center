import { sql, type SQL } from 'drizzle-orm';
import { recordEvent } from '../audit';
import type { Db } from '../db';
import { documentFile, ndaAcceptance, outboundEmail, setting, subprocessor } from '../db/schema';
import type { StorageAdapter } from './index';

/**
 * Every column that holds a storage key as its value. A column missing here
 * is a column whose objects the sweep deletes while their rows still name
 * them, so `tests/unit/storage-sweep-columns.test.ts` reads the schema and
 * fails on any key-like column this list and its exclusions do not account for.
 */
export const STORAGE_KEY_COLUMNS = [
	documentFile.storageKey,
	ndaAcceptance.recordPdfKey,
	subprocessor.logoStorageKey
] as const;

/**
 * Every jsonb column that can carry a storage key somewhere inside it: the
 * branding setting (logos, typefaces) and a queued mail's attachments. Any
 * string anywhere in the document that equals a key names it, whatever field
 * it sits in, so a new field in either needs nothing here.
 */
export const STORAGE_KEY_DOCUMENTS = [setting.value, outboundEmail.payload] as const;

/** An upload's row commits within seconds of its object; a day is the margin. */
export const SWEEP_MIN_AGE_MS = 24 * 60 * 60 * 1000;
/**
 * The most unnamed objects one run deletes. A leftover is what one failed
 * deletion or one failed upload leaves, so a store holding more than this at
 * once disagrees with its database for another reason: a database restored
 * without its files, or a deployment pointed at another database. The sweep
 * then deletes nothing and says so, rather than deleting what is still wanted.
 */
export const SWEEP_MAX_UNNAMED = 100;
/** Candidates checked against the database per query. */
const BATCH = 500;

/**
 * Deletes stored objects that no row names and that are older than a day:
 * what a failed deletion after a commit, or an upload whose transaction
 * rolled back after its object was written, leaves behind.
 *
 * The listing is read lazily and checked a batch at a time, so a large store
 * is never held in memory. An object is deleted only when it was old at
 * listing time and unnamed in a query made after the listing: an upload's
 * object is new until its row has long committed. Nothing is deleted until
 * the whole store has been checked, and nothing at all when the database
 * names none of the old objects (an empty or another database) or leaves more
 * than `SWEEP_MAX_UNNAMED` unnamed. Records one event per run that deleted
 * something, with the count and no keys.
 */
export async function sweepStorage(
	db: Db,
	storage: StorageAdapter,
	opts: { now?: Date; minAgeMs?: number; maxUnnamed?: number } = {}
): Promise<number> {
	const cutoff = (opts.now ?? new Date()).getTime() - (opts.minAgeMs ?? SWEEP_MIN_AGE_MS);
	const maxUnnamed = opts.maxUnnamed ?? SWEEP_MAX_UNNAMED;
	const unnamed: string[] = [];
	let named = 0;
	let batch: string[] = [];

	const check = async () => {
		const names = await namedKeys(db, batch);
		for (const key of batch) {
			if (names.has(key)) named += 1;
			else unnamed.push(key);
		}
		batch = [];
	};

	for await (const object of storage.list()) {
		if (object.modifiedAt.getTime() >= cutoff) continue;
		batch.push(object.key);
		if (batch.length >= BATCH) await check();
		if (unnamed.length > maxUnnamed) break;
	}
	if (batch.length > 0 && unnamed.length <= maxUnnamed) await check();

	if (unnamed.length === 0) return 0;
	if (named === 0 || unnamed.length > maxUnnamed) {
		console.error(
			JSON.stringify({
				level: 'error',
				job: 'storage:sweep',
				message:
					named === 0
						? 'the database names none of the stored files; deleted nothing'
						: `more than ${maxUnnamed} stored files are named by no row; deleted nothing`,
				named,
				unnamed: unnamed.length
			})
		);
		return 0;
	}

	let deleted = 0;
	for (const key of unnamed) {
		try {
			await storage.delete(key);
			deleted += 1;
		} catch (cause) {
			console.error(
				JSON.stringify({
					level: 'warn',
					job: 'storage:sweep',
					message: 'could not delete an unnamed object',
					key,
					error: cause instanceof Error ? cause.message : String(cause)
				})
			);
		}
	}

	if (deleted > 0) {
		await recordEvent(db, {
			action: 'stored_object.deleted',
			actor: { type: 'system', id: null },
			subjectType: 'stored_object',
			meta: { objectCount: deleted }
		});
	}
	return deleted;
}

/** Which of `keys` some row names, in a column or anywhere in a document. */
async function namedKeys(db: Db, keys: readonly string[]): Promise<Set<string>> {
	const candidates = sql`${sql.param([...keys])}::text[]`;
	const sources: SQL[] = [
		...STORAGE_KEY_COLUMNS.map(
			(column) =>
				sql`SELECT ${column} AS key FROM ${column.table} WHERE ${column} = ANY(${candidates})`
		),
		...STORAGE_KEY_DOCUMENTS.map(
			(column) =>
				sql`SELECT found #>> '{}' AS key
					FROM ${column.table}, jsonb_path_query(${column}, 'strict $.** ? (@.type() == "string")') AS found
					WHERE found #>> '{}' = ANY(${candidates})`
		)
	];
	const rows = (await db.execute(sql.join(sources, sql` UNION `))) as unknown as {
		key: string;
	}[];
	return new Set(rows.map((row) => row.key));
}
