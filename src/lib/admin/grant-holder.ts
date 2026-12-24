import { m } from '../paraglide/messages.js';

type Holder = { name: string; email: string; requesterPurged: boolean };

/** `address` is null for an erased person, whose stored one is a placeholder. */
export function grantHolder(row: Holder): { title: string; address: string | null } {
	return row.requesterPurged
		? { title: m.admin_request_erased_title(), address: null }
		: { title: row.name || row.email, address: row.email };
}

export function revokeQuestion(row: Holder & { expiresAt: Date | null }): string {
	if (row.requesterPurged) return m.admin_grant_revoke_erased_confirm();
	return row.expiresAt
		? m.admin_grant_revoke_confirm({ email: row.email })
		: m.admin_grant_revoke_waiting_confirm({ email: row.email });
}
