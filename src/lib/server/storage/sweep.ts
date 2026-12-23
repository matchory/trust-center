import { sql, type SQL } from 'drizzle-orm';
import { recordEvent } from '../audit';
import type { Db } from '../db';
import { documentFile, ndaAcceptance, outboundEmail, setting, subprocessor } from '../db/schema';
import type { StorageAdapter } from './index';

/** The sweep deletes the objects of any key column missing here. */
export const STORAGE_KEY_COLUMNS = [
	documentFile.storageKey,
	documentFile.thumbnailKey,
	ndaAcceptance.recordPdfKey,
	subprocessor.logoStorageKey
] as const;

export const STORAGE_KEY_DOCUMENTS = [setting.value, outboundEmail.payload] as const;

export const SWEEP_MIN_AGE_MS = 24 * 60 * 60 * 1000;
// More than this means the database and the store do not belong together, so nothing is deleted.
export const SWEEP_MAX_UNNAMED = 100;
const BATCH = 500;

/** Old at listing time and unnamed in a later query, so an upload in progress is safe. */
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
