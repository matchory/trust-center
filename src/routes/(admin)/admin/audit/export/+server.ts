import { requireAdminRole } from '$lib/server/admin/guard';
import {
	MAX_LIMIT,
	queryEventsForExport,
	recordEvent,
	type AuditExportRow
} from '$lib/server/audit';
import { getDb } from '$lib/server/db/instance';
import { filterFrom } from '../filter';
import type { RequestHandler } from './$types';

/**
 * The file's column names, keyed by the field each one publishes. One list, not
 * a header array beside a value array: those were coupled by position with
 * nothing checking the pairing, so reordering either shipped every value under
 * the wrong header — silent corruption of the one artifact an auditor reads.
 * Typed as an exhaustive `Record`, so a new field on `AuditExportRow` cannot be
 * added without naming its column.
 */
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

/** Quote every field, double any embedded quote — RFC 4180, applied
 * uniformly rather than only where a value happens to contain a comma. */
function csvField(value: string | null): string {
	return `"${(value ?? '').replace(/"/g, '""')}"`;
}

function csvRow(fields: readonly (string | null)[]): string {
	return fields.map(csvField).join(',');
}

export const GET: RequestHandler = async ({ locals, url }) => {
	// Admin only, matching the page. A +server.ts endpoint does not run the
	// admin layout's load, so this call is the only gate on this URL.
	const staff = requireAdminRole(locals, 'The audit log is restricted to administrators.');

	const db = getDb();
	const filter = filterFrom(url.searchParams);
	const rows = await queryEventsForExport(db, filter);

	// The same trigger `access_report.generated` logs against — personal data
	// (this table's ip/ua/actor_id columns) leaving the box as a portable file,
	// not "is this artifact evidence". Before the body is returned so a download
	// cannot complete unrecorded (precedent: delivery/serve.ts). meta carries the
	// filter and a count, never the rows: those counts are what the sibling
	// event logs too, and a row's ip/ua/actor_id are exactly what this file's
	// own module comment (src/lib/server/audit/meta-keys.ts) says `meta` must
	// never carry.
	await recordEvent(db, {
		action: 'audit_export.generated',
		actor: { type: 'staff', id: staff.id },
		meta: {
			filterAction: filter.action ?? null,
			filterActorType: filter.actorType ?? null,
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
			// This is a plain data dump of a table that carries every actor's IP —
			// not evidence (no header, no scope statement; that is the PDF access
			// report's job), but still nothing an intermediary should hold a copy of.
			'cache-control': 'no-store',
			// For a tool, not a human — the caption beside the export button on the
			// page is what a person actually sees before downloading.
			'x-audit-export-cap': String(MAX_LIMIT)
		}
	});
};
