import { describe, expect, it } from 'vitest';
import { requestRowAction } from '../../src/lib/admin/request-row';

const row = (status: 'pending' | 'info_requested' | 'approved' | 'denied') => ({
	id: '00000000-0000-4000-8000-000000000001',
	email: 'j.moreau@acme.example',
	status,
	requesterPurged: false
});

describe('requestRowAction', () => {
	it('is a Review button while the request waits on a person', () => {
		for (const status of ['pending', 'info_requested'] as const) {
			expect(requestRowAction(row(status), 'en', 'request')).toMatchObject({
				label: 'Prüfen',
				kind: 'button',
				href: '/en/admin/requests/00000000-0000-4000-8000-000000000001',
				testId: 'request-open-00000000-0000-4000-8000-000000000001',
				context: 'j.moreau@acme.example'
			});
		}
	});

	it('names an erased requester as erased, not by the placeholder address', () => {
		expect(
			requestRowAction({ ...row('denied'), requesterPurged: true }, 'en', 'request').context
		).toBe('Gelöschte Person');
	});

	it('is an Open link once it is decided', () => {
		for (const status of ['approved', 'denied'] as const) {
			expect(requestRowAction(row(status), 'en', 'overview-requests')).toMatchObject({
				label: 'Öffnen',
				kind: 'link',
				testId: 'overview-requests-open-00000000-0000-4000-8000-000000000001'
			});
		}
	});
});
