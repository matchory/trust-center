import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizeQuestion } from '../../src/lib/answers/normalize';
import { agreementOwed, grantAgreements } from '../../src/lib/server/access/agreements';
import { grantIsLive, grantIsRunning } from '../../src/lib/server/access/grant-state';
import {
	countGrantDocuments,
	grantedDocuments,
	heldBackDocuments,
	mayDownload
} from '../../src/lib/server/access/grants';
import { showsRestrictedAnswersSetting } from '../../src/lib/server/access/portal-settings';
import { resolveAccess, resolveGrants } from '../../src/lib/server/access/resolve';
import { setGrantTiers } from '../../src/lib/server/access/scope';
import { answerAccess, countGrantAnswers } from '../../src/lib/server/access/your-answers';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGrantDocument,
	accessGrantGroup,
	accessGrantNda,
	accessGroup,
	accessRule,
	answer,
	answerTranslation,
	document,
	documentGroup,
	ndaAcceptance,
	ndaTemplateVersion,
	requester,
	setting
} from '../../src/lib/server/db/schema';
import { recordAcceptance } from '../../src/lib/server/nda/acceptance';
import { acceptanceScopeSetting, defaultTemplateSetting } from '../../src/lib/server/nda/settings';
import { deleteAnswerCategories, insertAnswerCategory } from '../helpers/answers';
import { useTestConfig } from '../helpers/config';
import { setAsideGatedContent } from '../helpers/gated-content';
import {
	inDays,
	seedAgreement,
	seedDocument,
	SeededRows,
	seedGrant,
	seedRequester,
	seedRule
} from '../setup/fixtures';

const LOCALES = ['de', 'en'];
const OPTIONS = { locales: LOCALES };
const DOMAIN = 'resolve.example';

type Agreement = 'standard' | 'group' | 'retired';
type Tier = 'request' | 'nda';
type Phase = 'running' | 'waiting' | 'overdue' | 'closed' | 'expired' | 'revoked';

interface GrantShape {
	phase: Phase;
	tiers: Tier[];
	documents: number[];
	groups: ('group' | 'retired')[];
	waived: Agreement[];
}

let db: Db;
let close: () => Promise<void>;
let restoreGatedContent: () => Promise<void>;
let categoryId: string;
let ruleId: string;
const seeded = new SeededRows();
const agreements = {} as Record<Agreement, Awaited<ReturnType<typeof seedAgreement>>>;
const groups = {} as Record<'group' | 'retired', string>;
const documents: string[] = [];
const people: { requesterId: string; grants: string[]; shape: string }[] = [];

const EXPIRES: Record<Phase, () => Date | null> = {
	running: () => inDays(30),
	waiting: () => null,
	overdue: () => null,
	closed: () => null,
	expired: () => inDays(-1),
	revoked: () => inDays(30)
};

async function seedPerson(shapes: readonly GrantShape[], accepted: readonly Agreement[]) {
	const requesterId = await seedRequester(db, { email: `${randomUUID()}@${DOMAIN}` });
	seeded.requesters.push(requesterId);
	await db.update(requester).set({ companyDomain: DOMAIN }).where(eq(requester.id, requesterId));

	const grants: string[] = [];
	for (const [index, shape] of shapes.entries()) {
		const expiresAt = EXPIRES[shape.phase]();
		const grantId = await seedGrant(db, {
			requesterId,
			expiresAt: expiresAt && new Date(expiresAt.getTime() + index * 86_400_000),
			acceptanceDueAt: expiresAt ? null : inDays(shape.phase === 'waiting' ? 7 : -1)
		});
		if (shape.phase === 'closed' || shape.phase === 'revoked') {
			await db
				.update(accessGrant)
				.set(shape.phase === 'closed' ? { closedAt: new Date() } : { revokedAt: new Date() })
				.where(eq(accessGrant.id, grantId));
		}
		await setGrantTiers(db, grantId, shape.tiers);
		for (const at of shape.documents) {
			await db.insert(accessGrantDocument).values({ grantId, documentId: documents[at]! });
		}
		for (const group of shape.groups) {
			await db.insert(accessGrantGroup).values({ grantId, groupId: groups[group] });
		}
		for (const name of shape.waived) {
			await db.insert(accessGrantNda).values({
				grantId,
				ndaTemplateId: agreements[name].templateId,
				disposition: 'waived'
			});
		}
		grants.push(grantId);
		seeded.grants.push(grantId);
	}
	for (const name of accepted) {
		await recordAcceptance(db, {
			requesterId,
			versionId: agreements[name].versionId,
			typedName: 'A Person',
			sha256: agreements[name].sha256,
			ip: null,
			ua: null,
			locales: LOCALES
		});
	}
	people.push({ requesterId, grants, shape: JSON.stringify({ shapes, accepted }) });
}

/** Seeded, so a failure names the same person on every run. */
function random(seed: number) {
	return () => {
		seed = (Math.imul(seed ^ (seed >>> 15), 1 | seed) + 0x6d2b79f5) | 0;
		return ((seed ^ (seed >>> 14)) >>> 0) / 4294967296;
	};
}

beforeAll(async () => {
	useTestConfig();
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
	restoreGatedContent = await setAsideGatedContent(db);
	for (const name of ['standard', 'group', 'retired'] as const) {
		agreements[name] = await seedAgreement(db, {
			slug: `resolve-${name}-${randomUUID()}`,
			locales: LOCALES
		});
		seeded.templates.push(agreements[name].templateId);
	}
	for (const name of ['group', 'retired'] as const) {
		const [row] = await db
			.insert(accessGroup)
			.values({
				slug: `resolve-${name}-${randomUUID()}`,
				position: 0,
				ndaTemplateId: agreements[name].templateId
			})
			.returning({ id: accessGroup.id });
		groups[name] = row!.id;
		seeded.groups.push(row!.id);
	}
	for (const tier of ['request', 'nda'] as const) {
		for (const memberships of [[], ['group'], ['retired'], ['group', 'retired']] as const) {
			for (const file of [true, false]) {
				const id = await seedDocument(db, { slug: `resolve-${randomUUID()}`, tier, file });
				for (const name of memberships) {
					await db.insert(documentGroup).values({ documentId: id, groupId: groups[name] });
				}
				documents.push(id);
			}
		}
	}
	documents.push(
		await seedDocument(db, { slug: `resolve-${randomUUID()}`, tier: 'request', status: 'draft' }),
		await seedDocument(db, { slug: `resolve-${randomUUID()}`, tier: 'public' })
	);
	seeded.documents.push(...documents);
	for (const row of await db
		.select({ categoryId: document.categoryId })
		.from(document)
		.where(inArray(document.id, documents))) {
		seeded.categories.push(row.categoryId);
	}

	categoryId = await insertAnswerCategory(db, 'resolve');
	for (const [tier, count] of [
		['request', 2],
		['nda', 1]
	] as const) {
		for (let index = 0; index < count; index++) {
			const slug = `resolve-${tier}-${index}`;
			const [row] = await db
				.insert(answer)
				.values({ slug, tier, published: true, categoryId })
				.returning({ id: answer.id });
			await db.insert(answerTranslation).values({
				answerId: row!.id,
				locale: 'de',
				question: slug,
				normalized: normalizeQuestion(slug),
				answer: slug
			});
		}
	}
	ruleId = await seedRule(db, { pattern: DOMAIN, tiers: ['request'] });

	const one = { documents: [], groups: [], waived: [] };
	for (const phase of ['running', 'waiting'] as const) {
		for (const tiers of [['request'], ['nda'], ['request', 'nda']] as Tier[][]) {
			for (const accepted of [[], ['standard']] as Agreement[][]) {
				for (const waived of [[], ['standard', 'group', 'retired']] as Agreement[][]) {
					await seedPerson([{ ...one, phase, tiers, waived }], accepted);
				}
			}
		}
		for (const at of documents.keys()) {
			if (at % 2 === (phase === 'running' ? 1 : 0)) continue;
			await seedPerson([{ ...one, phase, tiers: [], documents: [at] }], []);
		}
	}

	const next = random(20261225);
	const some = <T>(from: readonly T[], share: number) => from.filter(() => next() < share);
	const phases: Phase[] = ['running', 'waiting', 'overdue', 'closed', 'expired', 'revoked'];
	for (let count = 0; count < 40; count++) {
		const shapes = Array.from({ length: 1 + Math.floor(next() * 3) }, () => ({
			phase: phases[Math.floor(next() ** 2 * phases.length)]!,
			tiers: some(['request', 'nda'] as const, 0.3),
			documents: some([...documents.keys()], 0.15),
			groups: some(['group', 'retired'] as const, 0.2),
			waived: some(['standard', 'group', 'retired'] as const, 0.25)
		}));
		await seedPerson(shapes, some(['standard', 'group', 'retired'] as const, 0.3));
	}
	// After the acceptances: nobody can accept, nor have accepted, one with no version in force.
	await db
		.update(ndaTemplateVersion)
		.set({ retiredAt: new Date() })
		.where(eq(ndaTemplateVersion.id, agreements.retired.versionId));
});

afterAll(async () => {
	await restoreGatedContent();
	await db.delete(ndaAcceptance).where(inArray(ndaAcceptance.requesterId, seeded.requesters));
	await db.delete(accessRule).where(eq(accessRule.id, ruleId));
	await db
		.delete(setting)
		.where(
			inArray(setting.key, [
				showsRestrictedAnswersSetting.key,
				defaultTemplateSetting.key,
				acceptanceScopeSetting.key
			])
		);
	await deleteAnswerCategories(db, [categoryId]);
	await seeded.cleanUp(db);
	await close();
});

const sorted = <T>(values: Iterable<T>) => [...values].sort();

async function before({ requesterId, grants }: (typeof people)[number], asked: string[]) {
	const open = await grantedDocuments(db, requesterId, OPTIONS);
	const openIds = new Set(open.map((row) => row.documentId));
	const held = await heldBackDocuments(db, requesterId, OPTIONS);
	const byGrant = await grantAgreements(db, inArray(accessGrant.id, grants), OPTIONS);
	const live = await grantAgreements(
		db,
		and(eq(accessGrant.requesterId, requesterId), grantIsLive(new Date())),
		OPTIONS
	);
	const outstanding = [...live.values()].flatMap((grant) =>
		grant.owed.filter((row) => row.signable && !row.acceptedAt).map((row) => row.templateId)
	);
	const owedNow = [];
	for (const { templateId } of Object.values(agreements)) {
		if (await agreementOwed(db, requesterId, templateId, OPTIONS)) owedNow.push(templateId);
	}
	const downloads = [];
	for (const id of asked) {
		if (await mayDownload(db, requesterId, id, OPTIONS)) downloads.push(id);
	}
	const counts = [];
	for (const id of grants) {
		counts.push([await countGrantDocuments(db, id, OPTIONS), await countGrantAnswers(db, id)]);
	}
	return {
		open: sorted(open.map((row) => `${row.documentId} ${row.expiresAt.toISOString()}`)),
		waiting: sorted(held.waiting.filter((id) => !openIds.has(id))),
		unavailable: sorted(held.unavailable.filter((id) => !openIds.has(id))),
		answers: sorted(await answerAccess(db, requesterId)),
		outstanding: sorted(new Set(outstanding)),
		owedNow: sorted(owedNow),
		downloads: sorted(downloads),
		counts,
		grants: grants.map((id) => byGrant.get(id) ?? null)
	};
}

async function after({ requesterId, grants }: (typeof people)[number], asked: string[]) {
	const access = await resolveAccess(db, requesterId, OPTIONS);
	const byGrant = await resolveGrants(db, inArray(accessGrant.id, grants), OPTIONS);
	const own = eq(accessGrant.requesterId, requesterId);
	const live = await resolveGrants(db, and(own, grantIsLive(new Date())), OPTIONS);
	const downloads = [];
	for (const documentId of asked) {
		const running = await resolveGrants(db, and(own, grantIsRunning()), { ...OPTIONS, documentId });
		if ([...running.values()].some((grant) => grant.items.some((item) => item.state === 'open'))) {
			downloads.push(documentId);
		}
	}
	return {
		open: sorted(
			access.documents.open.map((row) => `${row.documentId} ${row.expiresAt.toISOString()}`)
		),
		waiting: sorted(access.documents.waiting),
		unavailable: sorted(access.documents.unavailable),
		answers: sorted(access.answers.keys()),
		outstanding: access.owed,
		owedNow: sorted(
			new Set(
				[...live.values()].flatMap((grant) =>
					grant.owed.filter((row) => row.signable).map((row) => row.templateId)
				)
			)
		),
		downloads: sorted(downloads),
		counts: grants.map((id) => {
			const open = (byGrant.get(id)?.items ?? []).filter((item) => item.state === 'open');
			return [
				open.filter((item) => item.kind === 'document' && item.hasFile).length,
				open.reduce((sum, item) => sum + (item.kind === 'answers' ? item.count : 0), 0)
			];
		}),
		grants: grants.map((id) => {
			const grant = byGrant.get(id);
			if (!grant) return null;
			const { deliverable, reachable, unresolvable, owed } = grant;
			return { deliverable, reachable, unresolvable, owed };
		})
	};
}

describe('the resolver answers as the functions it replaces', () => {
	it.each([
		['standard', true, 'person'],
		['standard', false, 'person'],
		['standard', true, 'domain'],
		['retired', true, 'person'],
		[null, true, 'person']
	] as const)(
		'default agreement %s, restricted answers shown %s, acceptance counts per %s',
		async (standard, showsAnswers, scope) => {
			await defaultTemplateSetting.set(db, standard && agreements[standard].templateId);
			await showsRestrictedAnswersSetting.set(db, showsAnswers);
			await acceptanceScopeSetting.set(db, scope);

			const differences = [];
			let opened = 0;
			for (const [index, person] of people.entries()) {
				const asked = documents.filter((_, at) => (at + index) % 5 === 0);
				const [old, now] = await Promise.all([before(person, asked), after(person, asked)]);
				opened += now.open.length + now.answers.length;
				if (!isDeepStrictEqual(old, now)) {
					differences.push({ shape: person.shape, old, now });
				}
			}
			expect(differences.slice(0, 3)).toEqual([]);
			expect(opened).toBeGreaterThan(20);
		},
		120_000
	);
});
