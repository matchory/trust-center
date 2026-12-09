import { AwsClient } from 'aws4fetch';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';

const ACCESS_KEY = 'auditsink';
const SECRET_KEY = 'auditsinksecret';
const BUCKET = 'audit';
const REGION = 'us-east-1';
/**
 * A second, plain bucket for the storage adapter. Storage deletes must really
 * remove objects, which the audit bucket's default retention exists to prevent.
 */
const STORAGE_BUCKET = 'storage';

let container: StartedTestContainer | undefined;

/**
 * The bucket is created **with object lock**, mirroring `mc mb --with-lock`, so
 * the integration tests exercise the same WORM behaviour the spike verified
 * (specs/2026-09-04-audit-sink-spike.md) rather than a plain bucket that would
 * pass the retry test for the wrong reason.
 *
 * Created over the S3 API with aws4fetch — already a dependency — instead of a
 * second `mc` image, which would double the pull for two requests.
 */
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

	// One day, so a failed teardown cannot leave a developer's Docker volume
	// holding undeletable objects for a meaningful length of time.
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

/**
 * Pinned by release tag and digest, on a registry that serves it without a
 * login. Two sources have been withdrawn from under this suite, each taking it
 * down in CI while machines with the image cached stayed green:
 * `quay.io/minio/minio` began refusing pulls (401) when MinIO stopped
 * publishing images, and Chainguard's free tier garbage-collected the pinned
 * digest within a week, then refused anonymous layer downloads for `latest`.
 *
 * `pgsty/minio` is Pigsty's community fork of the same server (AGPL), so the
 * object-lock behaviour the audit-sink spike verified is MinIO's own code, and
 * Docker Hub keeps a tagged release's digest for as long as the tag stands.
 */
const IMAGE =
	'pgsty/minio:RELEASE.2026-08-04T00-00-00Z@sha256:b6bfe7239bfc83fb90d31612d9704d86039dd714f7904b3f1ad68f211e602372';

export async function setup() {
	try {
		container = await new GenericContainer(IMAGE)
			.withCommand(['server', '/data'])
			// The image runs as an unprivileged user that owns nothing at `/data`.
			// A tmpfs is writable by it, and the data is thrown away either way.
			.withTmpFs({ '/data': 'rw' })
			.withEnvironment({ MINIO_ROOT_USER: ACCESS_KEY, MINIO_ROOT_PASSWORD: SECRET_KEY })
			.withExposedPorts(9000)
			.withWaitStrategy(Wait.forHttp('/minio/health/live', 9000))
			.start();
	} catch (cause) {
		// Vitest reports a failed global setup as "No test files found" above a
		// bare Docker error; say which image it was so the next reader need not
		// work it out from a status code.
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
