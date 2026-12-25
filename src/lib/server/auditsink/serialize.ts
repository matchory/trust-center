import { createHash } from 'node:crypto';
import type { StreamPosition } from '../audit/stream';

/** Bump when AUDIT_COLUMNS or the manifest changes. */
export const SERIALIZATION_VERSION = 4;

/** The wire order: append only, and bump the version, as every digest changes. */
export const AUDIT_COLUMNS = [
	'id',
	'seq',
	'at',
	'actor_type',
	'actor_id',
	'action',
	'subject_type',
	'subject_id',
	'ip',
	'ua',
	'request_id',
	'meta',
	'actor_grant_id',
	'actor_client_host',
	'actor_credential_id'
] as const;

/** All text: the driver would cut timestamps to milliseconds and jsonb numbers to doubles. */
export const AUDIT_SELECT = `
	e.id::text AS id,
	e.seq::text AS seq,
	to_char(e.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
	e.actor_type, e.actor_id, e.action, e.subject_type, e.subject_id, e.ip, e.ua, e.request_id,
	e.meta::text AS meta,
	e.actor_grant_id::text AS actor_grant_id, e.actor_client_host,
	e.actor_credential_id::text AS actor_credential_id
`;

export interface AuditRowText {
	id: string;
	seq: string;
	at: string;
	actor_type: string;
	actor_id: string | null;
	action: string;
	subject_type: string | null;
	subject_id: string | null;
	ip: string | null;
	ua: string | null;
	request_id: string | null;
	meta: string | null;
	actor_grant_id: string | null;
	actor_client_host: string | null;
	actor_credential_id: string | null;
}

/** `meta` is spliced in as raw text: JSON.parse would turn its numerics into doubles. */
export function serializeBatch(rows: readonly AuditRowText[]): {
	body: Uint8Array<ArrayBuffer>;
	digest: string;
} {
	const lines = rows.map((row) => {
		const fields = AUDIT_COLUMNS.map((column) => {
			if (column === 'meta') return `"meta":${row.meta ?? 'null'}`;
			if (column === 'seq') return `"seq":${Number(row.seq)}`;

			const value = row[column] as string | null;
			return `${JSON.stringify(column)}:${value === null ? 'null' : JSON.stringify(value)}`;
		});

		return `{${fields.join(',')}}`;
	});

	const body = new TextEncoder().encode(lines.length === 0 ? '' : `${lines.join('\n')}\n`);

	return { body, digest: createHash('sha256').update(body).digest('hex') };
}

/** Splits the digested bytes, so a stream sink ships exactly what the digest covers. */
export function canonicalLines(body: Uint8Array): string[] {
	const text = new TextDecoder().decode(body);
	return text.length === 0 ? [] : text.slice(0, -1).split('\n');
}

export function seqRange(rows: readonly { seq: string }[]): { min: bigint; max: bigint } {
	if (rows.length === 0) return { min: 0n, max: 0n };

	const seqs = rows.map((row) => BigInt(row.seq));

	return {
		min: seqs.reduce((a, b) => (b < a ? b : a)),
		max: seqs.reduce((a, b) => (b > a ? b : a))
	};
}

export interface BatchManifest {
	version: number;
	batch_id: string;
	created_at: string;
	prev_cursor: { xid: string; seq: string };
	cursor: { xid: string; seq: string };
	row_count: number;
	min_seq: string;
	max_seq: string;
	byte_count: number;
	digest: string;
	digest_algorithm: 'sha256';
}

export interface ManifestInput {
	id: string;
	createdAt: string;
	prevCursor: StreamPosition;
	cursor: StreamPosition;
	rowCount: number;
	minSeq: bigint;
	maxSeq: bigint;
	byteCount: number;
	digest: string;
}

export function buildManifest(input: ManifestInput): BatchManifest {
	return {
		version: SERIALIZATION_VERSION,
		batch_id: input.id,
		created_at: input.createdAt,
		prev_cursor: { xid: String(input.prevCursor.xid), seq: String(input.prevCursor.seq) },
		cursor: { xid: String(input.cursor.xid), seq: String(input.cursor.seq) },
		row_count: input.rowCount,
		min_seq: String(input.minSeq),
		max_seq: String(input.maxSeq),
		byte_count: input.byteCount,
		digest: input.digest,
		digest_algorithm: 'sha256'
	};
}
