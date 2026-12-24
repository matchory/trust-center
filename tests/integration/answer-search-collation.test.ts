import { randomUUID } from 'node:crypto';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { searchLibrary } from '../../src/lib/server/content/answer-library';
import { setAnswerTranslation } from '../../src/lib/server/content/answers';
import { createDb, type Db } from '../../src/lib/server/db';
import { answer } from '../../src/lib/server/db/schema';
import { insertAnswerCategory } from '../helpers/answers';

const name = `collation_${randomUUID().slice(0, 8)}`;
let admin: postgres.Sql;
let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
	const url = new URL(process.env.TEST_DATABASE_URL!);
	admin = postgres(url.href, { max: 1 });
	await admin.unsafe(`CREATE DATABASE "${name}" TEMPLATE template0 ENCODING 'UTF8' LOCALE 'C'`);
	url.pathname = `/${name}`;
	({ db, close } = createDb(url.href));
	await migrate(db, { migrationsFolder: './drizzle' });
});

afterAll(async () => {
	await close();
	await admin.unsafe(`DROP DATABASE "${name}"`);
	await admin.end();
});

it('matches a question in capital umlauts exactly where the database folds only ASCII', async () => {
	const [row] = await db
		.insert(answer)
		.values({
			slug: 'transfer',
			categoryId: await insertAnswerCategory(db),
			published: true,
			tier: 'public'
		})
		.returning({ id: answer.id });
	await setAnswerTranslation(db, row!.id, 'de', {
		question: 'VERSCHLÜSSELTE ÜBERMITTLUNG?',
		answer: 'Ja.'
	});

	const [found] = await searchLibrary(db, {
		question: 'Verschlüsselte Übermittlung',
		locale: 'de',
		defaultLocale: 'de',
		limit: 5,
		publishedOnly: false
	});

	expect(found).toMatchObject({ answerId: row!.id, matchedOn: 'question' });
});
