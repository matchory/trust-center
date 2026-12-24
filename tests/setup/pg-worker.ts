import postgres from 'postgres';

/**
 * Each worker runs its files one after another on a database of its own, copied from the migrated
 * one. Nothing may stay connected to a template, so the copy is made from the maintenance database.
 */
const template = new URL(process.env.TEST_DATABASE_TEMPLATE_URL!);
const name = `worker_${process.env.VITEST_POOL_ID ?? '0'}`;

const admin = new URL(template);
admin.pathname = '/postgres';
const sql = postgres(admin.href, { max: 1, onnotice: () => {} });
try {
	const [existing] = await sql`SELECT 1 FROM pg_database WHERE datname = ${name}`;
	if (!existing) {
		await sql.unsafe(`CREATE DATABASE "${name}" TEMPLATE "${template.pathname.slice(1)}"`);
	}
} finally {
	await sql.end();
}

const own = new URL(template);
own.pathname = `/${name}`;
process.env.TEST_DATABASE_URL = own.href;
