import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizeQuestion } from '../../src/lib/answers/normalize';
import { agreementOwed } from '../../src/lib/server/access/agreements';
import { showsRestrictedAnswersSetting } from '../../src/lib/server/access/portal-settings';
import {
	countItems,
	mayDownload,
	resolveAccess,
	resolveGrants
} from '../../src/lib/server/access/resolve';
import { setGrantTiers } from '../../src/lib/server/access/scope';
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

interface DocumentFacts {
	id: string;
	tier: Tier;
	groups: readonly ('group' | 'retired')[];
	file: boolean;
	/** Published, and at a tier a grant can cover. */
	grantable: boolean;
}

interface Person {
	requesterId: string;
	grants: { id: string; expiresAt: Date | null; shape: GrantShape }[];
	accepted: readonly Agreement[];
}

interface Settings {
	standard: 'standard' | 'retired' | null;
	showsAnswers: boolean;
	scope: 'person' | 'domain';
}

const ANSWERS: Record<Tier, number> = { request: 2, nda: 1 };

let db: Db;
let close: () => Promise<void>;
let restoreGatedContent: () => Promise<void>;
let categoryId: string;
let ruleId: string;
const seeded = new SeededRows();
const agreements = {} as Record<Agreement, Awaited<ReturnType<typeof seedAgreement>>>;
const groups = {} as Record<'group' | 'retired', string>;
const documents: DocumentFacts[] = [];
const people: Person[] = [];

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

	const grants: Person['grants'] = [];
	for (const [index, shape] of shapes.entries()) {
		const base = EXPIRES[shape.phase]();
		const expiresAt = base && new Date(base.getTime() + index * 86_400_000);
		const grantId = await seedGrant(db, {
			requesterId,
			expiresAt,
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
			await db.insert(accessGrantDocument).values({ grantId, documentId: documents[at]!.id });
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
		grants.push({ id: grantId, expiresAt, shape });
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
	people.push({ requesterId, grants, accepted });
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
				documents.push({ id, tier, groups: memberships, file, grantable: true });
			}
		}
	}
	for (const ungrantable of [
		{ tier: 'request', status: 'draft' },
		{ tier: 'public', status: 'published' }
	] as const) {
		const id = await seedDocument(db, { slug: `resolve-${randomUUID()}`, ...ungrantable });
		documents.push({ id, tier: 'request', groups: [], file: true, grantable: false });
	}
	const ids = documents.map((row) => row.id);
	seeded.documents.push(...ids);
	for (const row of await db
		.select({ categoryId: document.categoryId })
		.from(document)
		.where(inArray(document.id, ids))) {
		seeded.categories.push(row.categoryId);
	}

	categoryId = await insertAnswerCategory(db, 'resolve');
	for (const tier of ['request', 'nda'] as const) {
		for (let index = 0; index < ANSWERS[tier]; index++) {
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

/** What the seeded facts say, worked out without the database. */
function expected(person: Person, asked: readonly string[], settings: Settings) {
	const id = (name: Agreement) => agreements[name].templateId;
	// Everybody here shares one domain, so one acceptance counts for all of them.
	const accepted = new Set(
		settings.scope === 'domain' ? people.flatMap((row) => row.accepted) : person.accepted
	);
	accepted.delete('retired');

	const open = new Map<string, Date>();
	const waiting = new Set<string>();
	const unavailable = new Set<string>();
	const answers = new Set<Tier>();
	const owed = new Set<string>();
	const askedNow = new Set<string>();

	const grants = person.grants.map(({ expiresAt, shape }) => {
		const standard = settings.standard ? [settings.standard] : null;
		const unwaived = (names: Agreement[] | null) =>
			names && [...new Set(names)].filter((name) => !shape.waived.includes(name));
		const items = [
			...documents
				.filter(
					(row, at) =>
						row.grantable &&
						(shape.documents.includes(at) ||
							shape.tiers.includes(row.tier) ||
							row.groups.some((name) => shape.groups.includes(name)))
				)
				.map((row) => ({
					documentId: row.id,
					tier: null,
					useful: row.file,
					asks: unwaived(
						row.tier === 'nda' ? standard && [...row.groups, ...standard] : [...row.groups]
					)
				})),
			...shape.tiers
				.filter((tier) => settings.showsAnswers && (tier === 'request' || standard))
				.map((tier) => ({
					documentId: null,
					tier,
					useful: true,
					asks: unwaived(tier === 'nda' ? standard : [])
				}))
		];
		const asks = new Set(items.flatMap((item) => item.asks ?? []));
		const counts = { documentCount: 0, answerCount: 0 };

		for (const item of items) {
			if (!item.asks || (shape.phase !== 'running' && shape.phase !== 'waiting')) continue;
			const blockers = (shape.phase === 'waiting' ? [...asks] : item.asks).filter(
				(name) => !accepted.has(name)
			);
			if (shape.phase === 'running' && blockers.length === 0) {
				if (item.tier) {
					answers.add(item.tier);
					counts.answerCount += ANSWERS[item.tier];
				} else {
					if (expiresAt! > (open.get(item.documentId) ?? 0)) open.set(item.documentId, expiresAt!);
					if (item.useful) counts.documentCount++;
				}
			} else if (item.documentId) {
				if (blockers.includes('retired')) unavailable.add(item.documentId);
				else if (blockers.length > 0) waiting.add(item.documentId);
				else if (!item.useful) unavailable.add(item.documentId);
			}
		}
		if (shape.phase === 'running' || shape.phase === 'waiting') {
			for (const name of asks) {
				if (name === 'retired') continue;
				askedNow.add(id(name));
				if (!accepted.has(name)) owed.add(id(name));
			}
		}
		if (items.length === 0) return { counts, resolved: null };
		const offered = items.filter((item) => item.asks && item.useful);
		return {
			counts,
			resolved: {
				deliverable: offered.length,
				reachable: offered.filter((item) => !item.asks!.includes('retired')).length,
				unresolvable: items.filter((item) => !item.asks).length,
				owed: sorted(
					[...asks].map((name) => `${id(name)} ${name !== 'retired'} ${accepted.has(name)}`)
				)
			}
		};
	});

	return {
		open: sorted([...open].map(([documentId, until]) => `${documentId} ${until.toISOString()}`)),
		waiting: sorted([...waiting].filter((row) => !open.has(row))),
		unavailable: sorted([...unavailable].filter((row) => !open.has(row) && !waiting.has(row))),
		answers: sorted(answers),
		owed: sorted(owed),
		askedNow: sorted(askedNow),
		downloads: sorted(asked.filter((row) => open.has(row))),
		grants
	};
}

async function actual({ requesterId, grants }: Person, asked: readonly string[]) {
	const access = await resolveAccess(db, requesterId, OPTIONS);
	const ids = grants.map((grant) => grant.id);
	const byGrant = await resolveGrants(db, inArray(accessGrant.id, ids), OPTIONS);
	const askedNow = [];
	for (const { templateId } of Object.values(agreements)) {
		if (await agreementOwed(db, requesterId, templateId, OPTIONS)) askedNow.push(templateId);
	}
	const downloads = [];
	for (const id of asked) {
		if (await mayDownload(db, requesterId, id, OPTIONS)) downloads.push(id);
	}
	return {
		open: sorted(
			access.documents.open.map((row) => `${row.documentId} ${row.expiresAt.toISOString()}`)
		),
		waiting: sorted(access.documents.waiting),
		unavailable: sorted(access.documents.unavailable),
		answers: sorted(access.answers.keys()),
		owed: access.owed,
		askedNow: sorted(askedNow),
		downloads: sorted(downloads),
		grants: ids.map((id) => {
			const grant = byGrant.get(id);
			const counts = countItems(grant).open;
			if (!grant) return { counts, resolved: null };
			const { deliverable, reachable, unresolvable, owed } = grant;
			return {
				counts,
				resolved: {
					deliverable,
					reachable,
					unresolvable,
					owed: sorted(
						owed.map((row) => `${row.templateId} ${row.signable} ${row.acceptedAt !== null}`)
					)
				}
			};
		})
	};
}

describe('what a grant and a person can open', () => {
	it.each<Settings>([
		{ standard: 'standard', showsAnswers: true, scope: 'person' },
		{ standard: 'standard', showsAnswers: false, scope: 'person' },
		{ standard: 'standard', showsAnswers: true, scope: 'domain' },
		{ standard: 'retired', showsAnswers: true, scope: 'person' },
		{ standard: null, showsAnswers: true, scope: 'person' }
	])(
		'default agreement $standard, restricted answers shown $showsAnswers, acceptance per $scope',
		async (settings) => {
			const { standard } = settings;
			await defaultTemplateSetting.set(db, standard && agreements[standard].templateId);
			await showsRestrictedAnswersSetting.set(db, settings.showsAnswers);
			await acceptanceScopeSetting.set(db, settings.scope);

			const differences = [];
			let opened = 0;
			for (const [index, person] of people.entries()) {
				const asked = documents.filter((_, at) => (at + index) % 5 === 0).map((row) => row.id);
				const [facts, resolved] = [expected(person, asked, settings), await actual(person, asked)];
				opened += resolved.open.length + resolved.answers.length;
				if (!isDeepStrictEqual(facts, resolved)) differences.push({ person, facts, resolved });
			}
			expect(differences.slice(0, 2)).toEqual([]);
			expect(opened).toBeGreaterThan(20);
		},
		120_000
	);
});
