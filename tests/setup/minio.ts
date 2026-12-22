import { AwsClient } from 'aws4fetch';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';

const ACCESS_KEY = 'auditsink';
const SECRET_KEY = 'auditsinksecret';
const BUCKET = 'audit';
const REGION = 'us-east-1';
/** Without object lock: under the audit bucket's retention, deletes remove nothing. */
const STORAGE_BUCKET = 'storage';

let container: StartedTestContainer | undefined;

/** With object lock: a plain bucket would pass the retry test for the wrong reason. */
async function createLockedBucket(endpoint: string): Promise<void> {
	const client = new AwsClient({
		accessKeyId: ACCESS_KEY,
		secretAccessKey: SECRET_KEY,
		service: 's3',
		region: REGION
	});

	const created = await client.fetch(`${endpoint}/${BUCKET}`, {
		method: 'PUT',
		headers: { 'x-amz-bucket-object-lock-enabled': 'true' }
	});
	if (!created.ok) {
		throw new Error(`MinIO: creating the locked bucket failed with ${created.status}`);
	}

	// One day, so a failed teardown does not leave undeletable objects for long.
	const retention = await client.fetch(`${endpoint}/${BUCKET}?object-lock=`, {
		method: 'PUT',
		headers: { 'content-type': 'application/xml' },
		body:
			'<ObjectLockConfiguration><ObjectLockEnabled>Enabled</ObjectLockEnabled>' +
			'<Rule><DefaultRetention><Mode>GOVERNANCE</Mode><Days>1</Days></DefaultRetention></Rule>' +
			'</ObjectLockConfiguration>'
	});
	if (!retention.ok) {
		throw new Error(`MinIO: setting default retention failed with ${retention.status}`);
	}
}

async function createPlainBucket(endpoint: string): Promise<void> {
	const client = new AwsClient({
		accessKeyId: ACCESS_KEY,
		secretAccessKey: SECRET_KEY,
		service: 's3',
		region: REGION
	});

	const created = await client.fetch(`${endpoint}/${STORAGE_BUCKET}`, { method: 'PUT' });
	if (!created.ok) {
		throw new Error(`MinIO: creating the storage bucket failed with ${created.status}`);
	}
}

/** A fork of the same server: MinIO itself no longer publishes images. */
const IMAGE =
	'pgsty/minio:RELEASE.2026-08-04T00-00-00Z@sha256:b6bfe7239bfc83fb90d31612d9704d86039dd714f7904b3f1ad68f211e602372';

export async function setup() {
	try {
		container = await new GenericContainer(IMAGE)
			.withCommand(['server', '/data'])
			// The image runs as an unprivileged user that cannot write `/data`.
			.withTmpFs({ '/data': 'rw' })
			.withEnvironment({ MINIO_ROOT_USER: ACCESS_KEY, MINIO_ROOT_PASSWORD: SECRET_KEY })
			.withExposedPorts(9000)
			.withWaitStrategy(Wait.forHttp('/minio/health/live', 9000))
			.start();
	} catch (cause) {
		// Vitest reports a failed global setup only as "No test files found".
		throw new Error(`The S3 test server could not be started from ${IMAGE}.`, { cause });
	}

	const endpoint = `http://${container.getHost()}:${container.getMappedPort(9000)}`;
	await createLockedBucket(endpoint);
	await createPlainBucket(endpoint);

	process.env.TEST_S3_ENDPOINT = endpoint;
	process.env.TEST_S3_BUCKET = BUCKET;
	process.env.TEST_S3_STORAGE_BUCKET = STORAGE_BUCKET;
	process.env.TEST_S3_REGION = REGION;
	process.env.TEST_S3_ACCESS_KEY = ACCESS_KEY;
	process.env.TEST_S3_SECRET_KEY = SECRET_KEY;
}

export async function teardown() {
	await container?.stop();
}
