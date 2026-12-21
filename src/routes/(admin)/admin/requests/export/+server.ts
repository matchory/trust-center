import { error } from '@sveltejs/kit';
import { parseRequestSegment } from '#lib/admin-types.ts';
import { listRequestsForAdmin, statusesForSegment } from '#lib/server/access/requests.ts';
import { redirectForeignNavigation } from '#lib/server/admin/guard.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { csvRow } from '#lib/server/csv.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import type { RequestHandler } from './$types';

/** What one row of the file holds. Strings throughout: this is a file, and the
 *  formatting decisions belong here rather than in a spreadsheet's guess. */
interface RequestExportRow {
	id: string;
	requestedAt: string;
	status: string;
	decidedAt: string | null;
	decidedBy: string | null;
	email: string;
	name: string;
	company: string;
	companyDomain: string;
	tiers: string;
	documentCount: string;
}

/**
 * The file's column names, keyed by the field each one publishes — one list,
 * not a header array beside a value array, which is the coupling that ships
 * every value under the wrong header the first time either is reordered
 * (precedent: the audit export). Exhaustive over `RequestExportRow`, so a new
 * field cannot be added without naming its column.
 */
const COLUMNS: Record<keyof RequestExportRow, string> = {
	id: 'id',
	requestedAt: 'requested_at',
	status: 'status',
	decidedAt: 'decided_at',
	decidedBy: 'decided_by',
	email: 'email',
	name: 'name',
	company: 'company',
	companyDomain: 'company_domain',
	tiers: 'tiers',
	documentCount: 'document_count'
};

const FIELDS = Object.keys(COLUMNS) as (keyof RequestExportRow)[];

export const GET: RequestHandler = async (event) => {
	redirectForeignNavigation(event, '/admin/requests');
	// Any signed-in staff member, matching the screen: an approver reads these
	// rows on the queue, so refusing them the file would be a gate that protects
	// nothing. Explicit because a +server.ts endpoint does not run the admin
	// layout's load, so this is the only gate on this URL (precedent: the audit
	// export's own `requireAdminRole` call, which differs because the audit log
	// carries every actor's IP and this does not).
	const staff = event.locals.staff;
	if (!staff) error(403, 'The request export is restricted to staff.');

	const db = getDb();
	const segment = parseRequestSegment(event.url.searchParams.get('segment'));
	const rows = await listRequestsForAdmin(db, { statuses: statusesForSegment(segment) });

	// Before the body is returned, so a download cannot complete unrecorded
	// (precedent: delivery/serve.ts, and the audit export beside it).
	await recordEvent(db, {
		action: 'request_export.generated',
		actor: { type: 'staff', id: staff.id },
		ip: clientIp(event) ?? undefined,
		ua: event.request.headers.get('user-agent') ?? undefined,
		meta: { segment, rowCount: rows.length }
	});

	const exported: RequestExportRow[] = rows.map((row) => ({
		id: row.id,
		requestedAt: row.createdAt.toISOString(),
		status: row.status,
		decidedAt: row.decidedAt?.toISOString() ?? null,
		// Which side decided, from the derivation §8.5.4 already relies on: a
		// decided request with no staff id is one a rule decided. The rule's
		// *name* stays on screen — recovering it is a second read against the
		// ledger, and this file's subject is the queue, not the rules.
		decidedBy: row.decidedAt === null ? null : row.decidedByStaffId === null ? 'rule' : 'staff',
		email: row.email,
		name: row.name,
		company: row.company,
		companyDomain: row.companyDomain,
		tiers: row.tiers.join(' '),
		documentCount: String(row.documentCount)
	}));

	const lines = [
		csvRow(Object.values(COLUMNS)),
		...exported.map((row) => csvRow(FIELDS.map((field) => row[field])))
	];

	const csv = `${lines.join('\r\n')}\r\n`;
	const filename = `requests-${new Date().toISOString().slice(0, 10)}.csv`;

	return new Response(csv, {
		headers: {
			'content-type': 'text/csv; charset=utf-8',
			'content-disposition': `attachment; filename="${filename}"`,
			// Every row carries an address a person gave us. Nothing between here
			// and the operator's disk should hold a copy.
			'cache-control': 'no-store'
		}
	});
};
