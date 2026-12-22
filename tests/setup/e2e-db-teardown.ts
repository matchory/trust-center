import postgres from 'postgres';

/** Its own file: Playwright imports it separately, which must not provision again. */
export default async function globalTeardown(): Promise<void> {
	const name = process.env.E2E_DATABASE_NAME;
	// Not DATABASE_URL: that names the database being dropped.
	const adminUrl = process.env.E2E_ADMIN_DATABASE_URL;
	if (!name || !adminUrl) return;

	const admin = postgres(adminUrl, { max: 1 });

	try {
		// FORCE: the app under test may still hold its pool open.
		await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
	} finally {
		await admin.end();
	}
}
