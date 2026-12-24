import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { DocumentStatus, DocumentTier } from '../../src/lib/content-types';
import { getLocale, overwriteGetLocale } from '../../src/lib/paraglide/runtime.js';
import type { Db } from '../../src/lib/server/db';
import {
	answer,
	answerTranslation,
	certification,
	certificationTranslation,
	control,
	controlEvidence,
	controlGroup,
	controlGroupTranslation,
	controlTranslation,
	document,
	documentCategory,
	documentCategoryTranslation,
	documentFile,
	documentTranslation,
	postureStatement,
	postureStatementTranslation,
	subprocessor,
	subprocessorTranslation,
	updatePost,
	updatePostTranslation
} from '../../src/lib/server/db/schema';
import { deleteAnswerCategories, insertAnswerCategory } from '../helpers/answers';
import { fakeRequestEvent } from '../helpers/request-event';

const run = randomUUID().slice(0, 8);
const shown = (what: string) => `shown-${what}-${run}`;
const hidden = (what: string) => `hidden-${what}-${run}`;

const originalGetLocale = getLocale;
const locale = 'en';
let db: Db;
let answerCategoryId: string;
let documentCategoryId: string;
let controlGroupId: string;
const certifications: string[] = [];
const statements: string[] = [];
const vendors: string[] = [];
const posts: string[] = [];

beforeAll(async () => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins'
	});
	overwriteGetLocale(() => locale);
	db = (await import('../../src/lib/server/db/instance')).getDb();
});

afterAll(async () => {
	overwriteGetLocale(originalGetLocale);
	await db.delete(postureStatement).where(inArray(postureStatement.id, statements));
	await db.delete(certification).where(inArray(certification.id, certifications));
	await db.delete(subprocessor).where(inArray(subprocessor.id, vendors));
	await db.delete(updatePost).where(inArray(updatePost.id, posts));
	await deleteAnswerCategories(db, [answerCategoryId]);
	await db.delete(controlGroup).where(inArray(controlGroup.id, [controlGroupId]));
	await db.delete(documentCategory).where(inArray(documentCategory.id, [documentCategoryId]));
});

async function insertDocument(name: string, tier: DocumentTier, status: DocumentStatus) {
	const [row] = await db
		.insert(document)
		.values({ slug: name, categoryId: documentCategoryId, tier, status })
		.returning({ id: document.id });
	await db
		.insert(documentTranslation)
		.values({ documentId: row!.id, locale, title: name, summary: name });
	const [file] = await db
		.insert(documentFile)
		.values({
			documentId: row!.id,
			locale,
			version: 1,
			storageKey: randomUUID(),
			sha256: 'x',
			sizeBytes: 1,
			filename: 'x.pdf',
			contentType: 'application/pdf',
			isCurrent: true
		})
		.returning({ id: documentFile.id });
	return { id: row!.id, fileId: file!.id };
}

async function insertControl(
	name: string,
	values: { status: string; published: boolean },
	evidence?: string,
	textLocale = locale
) {
	const [row] = await db
		.insert(control)
		.values({ slug: name, groupId: controlGroupId, ...values })
		.returning({ id: control.id });
	await db
		.insert(controlTranslation)
		.values({ controlId: row!.id, locale: textLocale, title: name, description: name });
	if (evidence)
		await db.insert(controlEvidence).values({ controlId: row!.id, documentId: evidence });
}

async function insertAnswer(name: string, tier: string, published: boolean) {
	const [row] = await db
		.insert(answer)
		.values({ slug: name, categoryId: answerCategoryId, tier, published })
		.returning({ id: answer.id });
	await db
		.insert(answerTranslation)
		.values({ answerId: row!.id, locale, question: name, normalized: name, answer: name });
}

async function insertCertification(name: string, published: boolean, documentId?: string) {
	const [row] = await db
		.insert(certification)
		.values({ slug: name, framework: name, published, certificateDocumentId: documentId })
		.returning({ id: certification.id });
	certifications.push(row!.id);
	await db
		.insert(certificationTranslation)
		.values({ certificationId: row!.id, locale, scope: name });
}

async function insertStatement(name: string, published: boolean, linkDocumentId: string) {
	const [row] = await db
		.insert(postureStatement)
		.values({ slug: name, published, linkKind: 'document', linkDocumentId, position: -1 })
		.returning({ id: postureStatement.id });
	statements.push(row!.id);
	await db
		.insert(postureStatementTranslation)
		.values({ statementId: row!.id, locale, label: name, statement: name });
}

async function insertVendor(name: string, published: boolean) {
	const [row] = await db
		.insert(subprocessor)
		.values({ slug: name, name, legalEntity: name, country: 'DE', region: 'Berlin', published })
		.returning({ id: subprocessor.id });
	vendors.push(row!.id);
	await db
		.insert(subprocessorTranslation)
		.values({ subprocessorId: row!.id, locale, purpose: name, dataCategories: name });
}

async function insertPost(name: string, publishedAt: Date | null) {
	const [row] = await db
		.insert(updatePost)
		.values({ slug: name, kind: 'advisory', publishedAt })
		.returning({ id: updatePost.id });
	posts.push(row!.id);
	await db
		.insert(updatePostTranslation)
		.values({ postId: row!.id, locale, title: name, body: `${name}.` });
}

it('holds nothing of any type that the public pages would not show', async () => {
	const [category] = await db
		.insert(documentCategory)
		.values({ slug: shown('category') })
		.returning({ id: documentCategory.id });
	documentCategoryId = category!.id;
	await db
		.insert(documentCategoryTranslation)
		.values({ categoryId: documentCategoryId, locale, name: shown('category') });
	const open = await insertDocument(shown('public'), 'public', 'published');
	const gated = await insertDocument(shown('nda'), 'nda', 'published');
	const draft = await insertDocument(hidden('draft'), 'public', 'draft');
	const archived = await insertDocument(hidden('archived'), 'request', 'archived');

	const [group] = await db
		.insert(controlGroup)
		.values({ slug: shown('group') })
		.returning({ id: controlGroup.id });
	controlGroupId = group!.id;
	await db
		.insert(controlGroupTranslation)
		.values({ groupId: controlGroupId, locale, name: shown('group') });
	await insertControl(shown('control'), { status: 'planned', published: true }, draft.id);
	await insertControl(hidden('control-draft'), { status: 'implemented', published: false });
	await insertControl(hidden('control-na'), { status: 'not_applicable', published: true });
	await insertControl(
		hidden('control-fr'),
		{ status: 'planned', published: true },
		undefined,
		'fr'
	);

	answerCategoryId = await insertAnswerCategory(db);
	await insertAnswer(shown('answer'), 'public', true);
	await insertAnswer(hidden('answer-draft'), 'public', false);
	await insertAnswer(hidden('answer-request'), 'request', true);
	await insertAnswer(hidden('answer-nda'), 'nda', true);

	await insertCertification(shown('certification'), true, gated.id);
	await insertCertification(shown('certification-2'), true, draft.id);
	await insertCertification(hidden('certification'), false, open.id);
	await insertStatement(shown('statement'), true, archived.id);
	await insertStatement(hidden('statement'), false, open.id);
	await insertVendor(shown('vendor'), true);
	await insertVendor(hidden('vendor'), false);
	await insertPost(shown('post'), new Date());
	await insertPost(hidden('post-draft'), null);
	await insertPost(hidden('post-scheduled'), new Date(Date.now() + 3_600_000));

	const { GET } = await import('../../src/routes/llms.txt/+server');
	const response = await GET(
		fakeRequestEvent({ params: {}, locals: { locale } }) as unknown as Parameters<typeof GET>[0]
	);
	const body = await response.text();

	for (const what of [
		'public',
		'nda',
		'control',
		'answer',
		'certification',
		'certification-2',
		'statement',
		'vendor',
		'post'
	]) {
		expect(body, what).toContain(shown(what));
	}
	expect(body.match(new RegExp(`hidden-[a-z-]+-${run}`, 'g'))).toBeNull();
	expect(body).toContain(open.fileId);
	for (const secret of [gated.fileId, draft.fileId, draft.id, archived.fileId, archived.id]) {
		expect(body).not.toContain(secret);
	}
});
