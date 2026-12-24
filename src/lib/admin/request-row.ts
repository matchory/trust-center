import { OPEN_REQUEST_STATUSES, type AccessRequestStatus } from '../access-types';
import { localizePath } from '../i18n/locale';
import { m } from '../paraglide/messages.js';
import type { RowAction } from './table';

export function requestRowAction(
	row: { id: string; email: string; status: AccessRequestStatus; requesterPurged: boolean },
	locale: string,
	testIdPrefix: string
): RowAction {
	const open = (OPEN_REQUEST_STATUSES as readonly string[]).includes(row.status);

	return {
		label: open ? m.admin_row_review() : m.admin_row_open(),
		href: localizePath(`/admin/requests/${row.id}`, locale),
		kind: open ? 'button' : 'link',
		testId: `${testIdPrefix}-open-${row.id}`,
		context: row.requesterPurged ? m.admin_request_erased_title() : row.email
	};
}
