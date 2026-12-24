import { and, asc, eq, isNull, ne, or } from 'drizzle-orm';
import type { Db } from '../db';
import { staffUser } from '../db/schema';

/** The current owner stays in the list whatever became of them, or a save would drop them. */
export async function listOwners(
	db: Db,
	currentOwnerId: string | null,
	options: { contributors: boolean }
): Promise<{ id: string; name: string }[]> {
	const eligible = and(
		isNull(staffUser.disabledAt),
		options.contributors ? undefined : ne(staffUser.role, 'contributor')
	);
	return db
		.select({ id: staffUser.id, name: staffUser.name })
		.from(staffUser)
		.where(currentOwnerId ? or(eligible, eq(staffUser.id, currentOwnerId)) : eligible)
		.orderBy(asc(staffUser.name));
}
