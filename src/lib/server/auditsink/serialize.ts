import { createHash } from 'node:crypto';

/** Bump when AUDIT_COLUMNS changes. Version 2 added the agent columns, version 3 the credential. */
export const SERIALIZATION_VERSION = 3;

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
	id::text AS id,
	seq::text AS seq,
	to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
	actor_type, actor_id, action, subject_type, subject_id, ip, ua, request_id,
	meta::text AS meta,
	actor_grant_id::text AS actor_grant_id, actor_client_host,
	actor_credential_id::text AS actor_credential_id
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
	prev_cursor: { xmin: string; seq: string };
	cursor: { xmin: string; seq: string };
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
	prevCursor: { xmin: bigint; seq: bigint };
	cursor: { xmin: bigint; seq: bigint };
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
		prev_cursor: { xmin: String(input.prevCursor.xmin), seq: String(input.prevCursor.seq) },
		cursor: { xmin: String(input.cursor.xmin), seq: String(input.cursor.seq) },
		row_count: input.rowCount,
		min_seq: String(input.minSeq),
		max_seq: String(input.maxSeq),
		byte_count: input.byteCount,
		digest: input.digest,
		digest_algorithm: 'sha256'
	};
}
