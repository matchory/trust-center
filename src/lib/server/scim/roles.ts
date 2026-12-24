import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { mapRole, type RoleGroups, type StaffRole } from '../auth/roles';
import { scimGroup, scimGroupMember } from '../db/schema';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Reader = Pick<PgDatabase<any, any, any>, 'select'>;

/** A setting holds what the groups claim does: a name, or an id that SCIM sends as `externalId`. */
const isRoleGroup = (groups: RoleGroups) => {
	const settings = Object.values(groups).filter((value) => value !== undefined);
	return or(inArray(scimGroup.displayName, settings), inArray(scimGroup.externalId, settings))!;
};

/**
 * Only once every configured group has arrived, and the admins' with someone in it: before that, a
 * person in two groups would lose the higher role to whichever arrives first.
 */
export async function scimDecides(db: Reader, groups: RoleGroups): Promise<boolean> {
	const present = await db
		.select({
			displayName: scimGroup.displayName,
			externalId: scimGroup.externalId,
			hasMember: sql<boolean>`EXISTS (
				SELECT 1 FROM ${scimGroupMember} WHERE ${scimGroupMember.groupId} = ${scimGroup.id}
			)`
		})
		.from(scimGroup)
		.where(isRoleGroup(groups));
	const matching = (setting: string) =>
		present.filter((row) => row.displayName === setting || row.externalId === setting);

	return (
		Object.values(groups).every((value) => value === undefined || matching(value).length > 0) &&
		matching(groups.admin).some((row) => row.hasMember)
	);
}

/** The role each SCIM user's groups map to, or only one user's, whether or not SCIM decides yet. */
export async function rolesFromGroups(
	db: Reader,
	groups: RoleGroups,
	scimUserId?: string
): Promise<Map<string, StaffRole>> {
	const rows = await db
		.select({
			userId: scimGroupMember.scimUserId,
			displayName: scimGroup.displayName,
			externalId: scimGroup.externalId
		})
		.from(scimGroupMember)
		.innerJoin(scimGroup, eq(scimGroup.id, scimGroupMember.groupId))
		.where(
			and(
				isRoleGroup(groups),
				scimUserId === undefined ? undefined : eq(scimGroupMember.scimUserId, scimUserId)
			)
		);

	const names = new Map<string, string[]>();
	for (const row of rows) {
		const own = names.get(row.userId) ?? [];
		own.push(row.displayName, ...(row.externalId === null ? [] : [row.externalId]));
		names.set(row.userId, own);
	}
	return new Map([...names].map(([userId, own]) => [userId, mapRole(own, groups)!]));
}

export async function scimRole(
	db: Reader,
	scimUserId: string,
	groups: RoleGroups
): Promise<StaffRole | null> {
	const role = (await rolesFromGroups(db, groups, scimUserId)).get(scimUserId);
	return role && (await scimDecides(db, groups)) ? role : null;
}
