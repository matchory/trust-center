import { error } from '@sveltejs/kit';
import { parseRequestSegment } from '#lib/admin-types.ts';
import { listRequestsForAdmin, statusesForSegment } from '#lib/server/access/queue.ts';
import { requestDrill } from '#lib/server/analytics/drill.ts';
import { redirectForeignNavigation } from '#lib/server/admin/guard.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { csvRow } from '#lib/server/csv.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import type { RequestHandler } from './$types';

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
	const staff = event.locals.staff;
	if (!staff) error(403, 'The request export is restricted to staff.');

	const db = getDb();
	const segment = parseRequestSegment(event.url.searchParams.get('segment'));
	const { where, narrowedBy, period } = await requestDrill(db, event.url.searchParams);
	const rows = await listRequestsForAdmin(db, { statuses: statusesForSegment(segment), where });

	await recordEvent(db, {
		action: 'request_export.generated',
		actor: { type: 'staff', id: staff.id },
		ip: clientIp(event) ?? undefined,
		ua: event.request.headers.get('user-agent') ?? undefined,
		meta: {
			segment,
			// Names only: a company's domain is personal data.
			narrowedBy,
			from: period?.from ?? null,
			to: period?.to ?? null,
			rowCount: rows.length
		}
	});

	const exported: RequestExportRow[] = rows.map((row) => ({
		id: row.id,
		requestedAt: row.createdAt.toISOString(),
		status: row.closedByErasure ? 'closed' : row.status,
		decidedAt: row.decidedAt?.toISOString() ?? null,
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
			'cache-control': 'no-store'
		}
	});
};
