import { eq, type SQL } from 'drizzle-orm';
import { recordEvent, type AuditActor, type Origin } from '../audit';
import { chatAccount, chatLinkCode } from '../db/schema';
import type { Db } from '../db';

export async function removeChatAccounts(
	tx: Db,
	which: SQL,
	by: { actor: AuditActor; origin?: Origin }
): Promise<number> {
	const removed = await tx
		.delete(chatAccount)
		.where(which)
		.returning({ id: chatAccount.id, kind: chatAccount.kind });
	for (const { id, kind } of removed) {
		await recordEvent(tx, {
			action: 'chat_account.unlinked',
			actor: by.actor,
			subjectType: 'chat_account',
			subjectId: id,
			...by.origin,
			meta: { kind }
		});
	}
	return removed.length;
}

/** The caller holds the person's row, as `linkWithCode` does before it writes. */
export async function endChatAccess(
	tx: Db,
	input: { staffId: string; byStaffId?: string; byScimSecretId?: string }
): Promise<void> {
	await tx.delete(chatLinkCode).where(eq(chatLinkCode.staffUserId, input.staffId));
	await removeChatAccounts(tx, eq(chatAccount.staffUserId, input.staffId), {
		actor: input.byStaffId
			? { type: 'staff', id: input.byStaffId }
			: input.byScimSecretId
				? { type: 'scim', id: input.byScimSecretId }
				: { type: 'system', id: null }
	});
}
