import { OPEN_REQUEST_STATUSES, type AccessRequestStatus } from '../access-types';
import { localizePath } from '../i18n/locale';
import { m } from '../paraglide/messages.js';
import type { RowAction } from './table';

/**
 * A request row's one action, as A1 and A2 draw it: `Review` while the request
 * waits on a person, `Open →` once it does not. Both lead to the request; the
 * word says whether there is work there.
 *
 * One function for both screens, so the Overview's embedded table and the
 * queue cannot come to disagree about which rows are work.
 */
export function requestRowAction(
	row: { id: string; email: string; status: AccessRequestStatus },
	locale: string,
	testIdPrefix: string
): RowAction {
	const open = (OPEN_REQUEST_STATUSES as readonly string[]).includes(row.status);

	return {
		label: open ? m.admin_row_review() : m.admin_row_open(),
		href: localizePath(`/admin/requests/${row.id}`, locale),
		kind: open ? 'button' : 'link',
		testId: `${testIdPrefix}-open-${row.id}`,
		context: row.email
	};
}
