import { and, eq, inArray } from 'drizzle-orm';
import { GATED_TIERS } from '../../src/lib/content-types';
import { answer, document } from '../../src/lib/server/db/schema';
import type { Db } from '../../src/lib/server/db';

/** A grant for a whole tier also covers what earlier files on this worker left behind. */
export async function setAsideGatedContent(db: Db): Promise<() => Promise<void>> {
	const documents = await db
		.select({ id: document.id, tier: document.tier })
		.from(document)
		.where(inArray(document.tier, [...GATED_TIERS]));
	const setTier = (tier: string, rows: readonly { id: string }[]) =>
		db
			.update(document)
			.set({ tier })
			.where(
				inArray(
					document.id,
					rows.map((row) => row.id)
				)
			);
	await setTier('public', documents);
	const answers = await db
		.update(answer)
		.set({ published: false })
		.where(and(eq(answer.published, true), inArray(answer.tier, [...GATED_TIERS])))
		.returning({ id: answer.id });

	return async () => {
		for (const tier of GATED_TIERS) {
			await setTier(
				tier,
				documents.filter((row) => row.tier === tier)
			);
		}
		await db
			.update(answer)
			.set({ published: true })
			.where(
				inArray(
					answer.id,
					answers.map((row) => row.id)
				)
			);
	};
}
