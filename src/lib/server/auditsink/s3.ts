import { AwsClient } from 'aws4fetch';
import { SinkError } from './port';
import type { Attestation, AuditSinkAdapter, ObjectLockStatus, SinkBatch } from './port';

const TIMEOUT_MS = 30_000;

export interface S3SinkConfig {
	bucket: string;
	region: string;
	endpoint?: string;
	accessKeyId: string;
	secretAccessKey: string;
	prefix?: string;
	fetch?: typeof fetch;
}

function datePath(at: Date): string {
	const yyyy = at.getUTCFullYear();
	const mm = String(at.getUTCMonth() + 1).padStart(2, '0');
	const dd = String(at.getUTCDate()).padStart(2, '0');

	return `${yyyy}/${mm}/${dd}`;
}

/** Deterministic, so a retry writes the same key; under object lock that adds a version. */
export function objectKeys(
	batchId: string,
	createdAt: Date,
	prefix?: string
): { body: string; manifest: string } {
	const base = `${prefix ? `${prefix}/` : ''}audit/${datePath(createdAt)}/${batchId}`;

	return { body: `${base}.ndjson`, manifest: `${base}.manifest.json` };
}

/** Nothing from the cause is kept: `last_error` sits in a table that forbids DELETE. */
function transportReason(cause: unknown): SinkError {
	const name = cause instanceof Error ? cause.name : '';

	return new SinkError(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network');
}

/** Cached for the process, failures too, so an admin render does not wait on S3. */
const lockProbes = new Map<string, Promise<ObjectLockStatus>>();

export function resetObjectLockProbes(): void {
	lockProbes.clear();
}

function parseLockMode(xml: string): ObjectLockStatus {
	if (/<Mode>\s*COMPLIANCE\s*<\/Mode>/i.test(xml)) return 'compliance';
	if (/<Mode>\s*GOVERNANCE\s*<\/Mode>/i.test(xml)) return 'governance';

	return 'none';
}

export function createS3Adapter(config: S3SinkConfig): AuditSinkAdapter {
	const client = new AwsClient({
		accessKeyId: config.accessKeyId,
		secretAccessKey: config.secretAccessKey,
		service: 's3',
		region: config.region
	});
	const doFetch = config.fetch ?? fetch;
	// Path-style: an S3-compatible store on a bare host or IP has no virtual-hosted form.
	const origin = config.endpoint
		? `${config.endpoint.replace(/\/$/, '')}/${config.bucket}`
		: `https://${config.bucket}.s3.${config.region}.amazonaws.com`;

	/** No object-lock headers: they would need s3:PutObjectRetention. */
	async function put(
		key: string,
		body: Uint8Array<ArrayBuffer>,
		contentType: string
	): Promise<void> {
		const signed = await client.sign(`${origin}/${key}`, {
			method: 'PUT',
			body,
			headers: { 'content-type': contentType }
		});

		let response: Response;
		try {
			response = await doFetch(signed, { signal: AbortSignal.timeout(TIMEOUT_MS) });
		} catch (cause) {
			throw transportReason(cause);
		}

		if (response.ok) return;

		const text = await response.text().catch(() => '');

		if (response.status === 401) throw new SinkError('auth', 401);
		if (response.status === 403) {
			throw /Signature|InvalidAccessKeyId|TokenRefreshRequired/.test(text)
				? new SinkError('auth', 403)
				: new SinkError('permission', 403);
		}
		if (response.status === 404) throw new SinkError('not_found', 404);
		throw new SinkError('http_status', response.status);
	}

	return {
		name: 's3',
		async ship(batch: SinkBatch): Promise<string> {
			const keys = objectKeys(batch.id, new Date(batch.manifest.created_at), config.prefix);

			// Body first: a manifest whose body never landed would look like tampering.
			await put(keys.body, batch.body, 'application/x-ndjson');
			await put(
				keys.manifest,
				new TextEncoder().encode(JSON.stringify(batch.manifest, null, 2)),
				'application/json'
			);

			return keys.body;
		},
		async objectLock(): Promise<ObjectLockStatus> {
			const cached = lockProbes.get(origin);
			if (cached) return cached;

			const probe = (async (): Promise<ObjectLockStatus> => {
				try {
					const signed = await client.sign(`${origin}?object-lock=`, { method: 'GET' });
					const response = await doFetch(signed, { signal: AbortSignal.timeout(TIMEOUT_MS) });

					// 404 is a bucket without lock; 403 is a write-only policy that may not read the setting.
					if (response.status === 404) return 'none';
					if (!response.ok) return 'unknown';

					return parseLockMode(await response.text());
				} catch {
					return 'unknown';
				}
			})();

			lockProbes.set(origin, probe);
			return probe;
		},
		async attest(attestation: Attestation): Promise<void> {
			const at = new Date(attestation.at);
			const stamp = at.toISOString().replace(/[:.]/g, '-');
			const key = `${config.prefix ? `${config.prefix}/` : ''}attest/${datePath(at)}/${stamp}.json`;

			await put(
				key,
				new TextEncoder().encode(JSON.stringify(attestation, null, 2)),
				'application/json'
			);
		}
	};
}
