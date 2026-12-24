import { redirectForeignNavigation, requireAdminRole } from '#lib/server/admin/guard.ts';
import {
	MAX_LIMIT,
	queryEventsForExport,
	recordEvent,
	type AuditExportRow
} from '#lib/server/audit/index.ts';
import { csvRow } from '#lib/server/csv.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { zonedFilterFrom } from '../filter';
import type { RequestHandler } from './$types';

const COLUMNS: Record<keyof AuditExportRow, string> = {
	seq: 'seq',
	at: 'at',
	actorType: 'actor_type',
	actorId: 'actor_id',
	action: 'action',
	subjectType: 'subject_type',
	subjectId: 'subject_id',
	ip: 'ip',
	ua: 'ua',
	meta: 'meta'
};

const FIELDS = Object.keys(COLUMNS) as (keyof AuditExportRow)[];

export const GET: RequestHandler = async (event) => {
	const { locals, url } = event;
	redirectForeignNavigation(event, '/admin/audit');
	// A `+server.ts` runs without the admin layout's load, so this is the only gate on the URL.
	const staff = requireAdminRole(locals, 'The audit log is restricted to administrators.');

	const db = getDb();
	const { filter } = await zonedFilterFrom(db, url.searchParams);
	const rows = await queryEventsForExport(db, filter);

	// Before the body is returned, so no export goes unrecorded. `meta` must never carry a row's ip, ua
	// or actor id.
	await recordEvent(db, {
		action: 'audit_export.generated',
		actor: { type: 'staff', id: staff.id },
		meta: {
			filterAction: filter.action ?? null,
			filterActorType: filter.actorType ?? null,
			// Without its id, which for a requester is personal data.
			filterSubjectType: filter.subjectType ?? null,
			filterDocumentId: filter.documentId ?? null,
			filterTier: filter.tier ?? null,
			since: filter.since?.toISOString() ?? null,
			from: filter.from?.toISOString() ?? null,
			to: filter.to?.toISOString() ?? null,
			rowCount: rows.length
		}
	});

	const lines = [
		csvRow(Object.values(COLUMNS)),
		...rows.map((row) => csvRow(FIELDS.map((field) => row[field])))
	];
	const csv = `${lines.join('\r\n')}\r\n`;
	const filename = `audit-${new Date().toISOString().slice(0, 10)}.csv`;

	return new Response(csv, {
		headers: {
			'content-type': 'text/csv; charset=utf-8',
			'content-disposition': `attachment; filename="${filename}"`,
			'cache-control': 'no-store',
			'x-audit-export-cap': String(MAX_LIMIT)
		}
	});
};
