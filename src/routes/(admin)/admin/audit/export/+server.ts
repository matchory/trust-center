import { requireAdminRole } from '$lib/server/admin/guard';
import { queryEventsForExport, type AuditExportRow } from '$lib/server/audit';
import { getDb } from '$lib/server/db/instance';
import { filterFrom } from '../+page.server';
import type { RequestHandler } from './$types';

const COLUMNS = [
	'seq',
	'at',
	'actor_type',
	'actor_id',
	'action',
	'subject_type',
	'subject_id',
	'ip',
	'ua',
	'meta'
] as const;

/** Quote every field, double any embedded quote — RFC 4180, applied
 * uniformly rather than only where a value happens to contain a comma. */
function csvField(value: string | null): string {
	return `"${(value ?? '').replace(/"/g, '""')}"`;
}

function csvRow(fields: readonly (string | null)[]): string {
	return fields.map(csvField).join(',');
}

function rowFields(row: AuditExportRow): (string | null)[] {
	return [
		row.seq,
		row.at,
		row.actorType,
		row.actorId,
		row.action,
		row.subjectType,
		row.subjectId,
		row.ip,
		row.ua,
		row.meta
	];
}

export const GET: RequestHandler = async ({ locals, url }) => {
	// Admin only, matching the page. A +server.ts endpoint does not run the
	// admin layout's load, so this call is the only gate on this URL.
	requireAdminRole(locals, 'The audit log is restricted to administrators.');

	const rows = await queryEventsForExport(getDb(), filterFrom(url.searchParams));

	const lines = [csvRow(COLUMNS), ...rows.map((row) => csvRow(rowFields(row)))];
	const csv = `${lines.join('\r\n')}\r\n`;
	const filename = `audit-${new Date().toISOString().slice(0, 10)}.csv`;

	return new Response(csv, {
		headers: {
			'content-type': 'text/csv; charset=utf-8',
			'content-disposition': `attachment; filename="${filename}"`,
			// This is a plain data dump of a table that carries every actor's IP —
			// not evidence (no header, no scope statement; that is the PDF access
			// report's job), but still nothing an intermediary should hold a copy of.
			'cache-control': 'no-store'
		}
	});
};
