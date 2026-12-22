import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { MAX_PUBLIC_POSTURE_STATEMENTS } from '../../src/lib/content-types';
import {
	answer,
	answerCategory,
	answerCategoryTranslation,
	answerTranslation,
	certification,
	certificationTranslation,
	control,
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
import { newStorageKey } from '../../src/lib/server/storage/local';
import { blankPdf } from './pdf';
import { storage } from './theme';
import type { Db } from '../../src/lib/server/db';

export interface PortalSeed {
	suffix: string;
	certifications: { id: string; slug: string }[];
	categories: { id: string; slug: string }[];
	documents: {
		public: { id: string; slug: string; fileId: string };
		request: { id: string; slug: string; fileId: string };
		nda: { id: string; slug: string; fileId: string };
	};
	extraDocuments: { id: string; slug: string }[];
	controlGroups: {
		id: string;
		slug: string;
		controls: { id: string; slug: string; status: string }[];
	}[];
	subprocessors: { id: string; slug: string }[];
	answers: { categoryId: string; publicIds: string[]; publicSlugs: string[]; internalId: string };
	updates: { id: string; slug: string; kind: string }[];
}

const DAY = 86_400_000;

type Pair = { en: string; de: string };

/**
 * Writes realistic portal content straight through Drizzle, so a spec can call
 * it in `beforeAll` without driving the admin UI. Every slug carries a per-call
 * suffix, so two calls (or two spec files) never collide on a unique slug.
 *
 * `opts.documents` adds that many extra published `request`-tier documents,
 * for the case where a list has to be long.
 */
export async function seedPortal(db: Db, opts: { documents?: number } = {}): Promise<PortalSeed> {
	const made: SeededIds = {
		categories: [],
		documents: [],
		certifications: [],
		controlGroups: [],
		subprocessors: [],
		answerCategories: [],
		answers: [],
		updates: []
	};
	try {
		return await insertPortal(db, opts, made);
	} catch (error) {
		// A seed that fails part-way would otherwise leave published rows behind
		// for every later spec to find, with no `PortalSeed` for a cleanup to use.
		await deleteSeeded(db, made).catch((cleanupError: unknown) => {
			throw new AggregateError([error, cleanupError], 'seedPortal failed and so did its undo');
		});
		throw error;
	}
}

/** Every id `seedPortal` wrote, recorded as each row lands. */
interface SeededIds {
	categories: string[];
	documents: string[];
	certifications: string[];
	controlGroups: string[];
	subprocessors: string[];
	answerCategories: string[];
	answers: string[];
	updates: string[];
}

async function insertPortal(
	db: Db,
	opts: { documents?: number },
	made: SeededIds
): Promise<PortalSeed> {
	const suffix = randomUUID().slice(0, 8);
	const slug = (base: string) => `${base}-${suffix}`;
	const now = Date.now();
	const pdf = await blankPdf();
	const store = storage();

	const categoryDefs: { base: string; name: Pair }[] = [
		{ base: 'certificates', name: { en: 'Certificates', de: 'Zertifikate' } },
		{ base: 'security-reports', name: { en: 'Security reports', de: 'Sicherheitsberichte' } },
		{ base: 'policies', name: { en: 'Policies', de: 'Richtlinien' } }
	];
	const categories: PortalSeed['categories'] = [];
	for (const [position, def] of categoryDefs.entries()) {
		const [row] = await db
			.insert(documentCategory)
			.values({ slug: slug(def.base), position })
			.returning({ id: documentCategory.id, slug: documentCategory.slug });
		made.categories.push(row!.id);
		categories.push(row!);
		await db.insert(documentCategoryTranslation).values(
			(['en', 'de'] as const).map((locale) => ({
				categoryId: row!.id,
				locale,
				name: def.name[locale]
			}))
		);
	}

	/** A published document with one current English PDF, so a download works. */
	async function insertDocument(
		base: string,
		categoryId: string,
		tier: 'public' | 'request' | 'nda',
		title: Pair,
		summary: Pair,
		position: number,
		// The home page shows pinned documents only (`documents.pin`).
		pinPosition: number | null = null
	) {
		const [doc] = await db
			.insert(document)
			.values({ slug: slug(base), categoryId, tier, status: 'published', position, pinPosition })
			.returning({ id: document.id, slug: document.slug });
		made.documents.push(doc!.id);
		await db.insert(documentTranslation).values(
			(['en', 'de'] as const).map((locale) => ({
				documentId: doc!.id,
				locale,
				title: title[locale],
				summary: summary[locale]
			}))
		);
		const key = newStorageKey();
		const stored = await store.put(key, pdf);
		const [file] = await db
			.insert(documentFile)
			.values({
				documentId: doc!.id,
				locale: 'en',
				version: 1,
				storageKey: key,
				sha256: stored.sha256,
				sizeBytes: stored.size,
				filename: `${base}.pdf`,
				contentType: 'application/pdf',
				pageCount: 1,
				isCurrent: true
			})
			.returning({ id: documentFile.id });
		return { id: doc!.id, slug: doc!.slug, fileId: file!.id };
	}

	const publicDoc = await insertDocument(
		'iso-27001-certificate',
		categories[0]!.id,
		'public',
		{ en: 'ISO/IEC 27001 certificate', de: 'ISO/IEC-27001-Zertifikat' },
		{
			en: 'The current certificate for our information security management system.',
			de: 'Das aktuelle Zertifikat für unser Informationssicherheits-Managementsystem.'
		},
		0,
		0
	);
	const requestDoc = await insertDocument(
		'penetration-test-2026',
		categories[1]!.id,
		'request',
		{ en: 'Penetration test summary 2026', de: 'Zusammenfassung Penetrationstest 2026' },
		{
			en: 'Scope, method and remediation status of the annual external penetration test.',
			de: 'Umfang, Vorgehen und Stand der Behebung des jährlichen externen Penetrationstests.'
		},
		0,
		1
	);
	const ndaDoc = await insertDocument(
		'business-continuity-plan',
		categories[2]!.id,
		'nda',
		{ en: 'Business continuity plan', de: 'Notfallplan' },
		{
			en: 'Recovery objectives, roles and the escalation path for a major outage.',
			de: 'Wiederanlaufziele, Rollen und Eskalationsweg bei einem schweren Ausfall.'
		},
		0,
		2
	);

	const extraDocuments: PortalSeed['extraDocuments'] = [];
	for (let index = 0; index < (opts.documents ?? 0); index++) {
		const number = index + 1;
		const extra = await insertDocument(
			`extra-document-${number}`,
			categories[1 + (index % 2)]!.id,
			'request',
			{ en: `Security report ${number}`, de: `Sicherheitsbericht ${number}` },
			{
				en: `Supporting evidence, part ${number}.`,
				de: `Ergänzender Nachweis, Teil ${number}.`
			},
			index + 1
		);
		extraDocuments.push({ id: extra.id, slug: extra.slug });
	}

	// One certificate valid for two more years, one inside the window
	// `fileValidity` calls `expiring`.
	const certDefs = [
		{
			base: 'iso-27001',
			framework: 'ISO/IEC 27001:2022',
			issuer: 'TÜV Nord CERT',
			validFrom: new Date(now - 365 * DAY),
			validUntil: new Date(now + 2 * 365 * DAY),
			documentId: publicDoc.id,
			scope: {
				en: 'Information security management for the logistics platform and its operations.',
				de: 'Informationssicherheitsmanagement für die Logistikplattform und ihren Betrieb.'
			}
		},
		{
			base: 'iso-22301',
			framework: 'ISO 22301:2019',
			issuer: 'Bureau Veritas',
			validFrom: new Date(now - 3 * 365 * DAY + 30 * DAY),
			validUntil: new Date(now + 30 * DAY),
			documentId: null,
			scope: {
				en: 'Business continuity management for the hosting and support organisation.',
				de: 'Business-Continuity-Management für die Hosting- und Support-Organisation.'
			}
		}
	];
	const certifications: PortalSeed['certifications'] = [];
	for (const [position, def] of certDefs.entries()) {
		const [row] = await db
			.insert(certification)
			.values({
				slug: slug(def.base),
				framework: def.framework,
				issuer: def.issuer,
				validFrom: def.validFrom,
				validUntil: def.validUntil,
				certificateDocumentId: def.documentId,
				published: true,
				position
			})
			.returning({ id: certification.id, slug: certification.slug });
		made.certifications.push(row!.id);
		certifications.push(row!);
		await db.insert(certificationTranslation).values(
			(['en', 'de'] as const).map((locale) => ({
				certificationId: row!.id,
				locale,
				scope: def.scope[locale]
			}))
		);
	}

	const groupDefs: {
		base: string;
		name: Pair;
		description: Pair;
		controls: { base: string; status: string; title: Pair; description: Pair }[];
	}[] = [
		{
			base: 'access-control',
			name: { en: 'Access control', de: 'Zugriffskontrolle' },
			description: {
				en: 'Who may reach systems and data, and how that is verified.',
				de: 'Wer auf Systeme und Daten zugreifen darf und wie das geprüft wird.'
			},
			controls: [
				{
					base: 'mfa',
					status: 'implemented',
					title: { en: 'Multi-factor authentication', de: 'Mehrfaktor-Authentifizierung' },
					description: {
						en: 'All staff accounts require a second factor.',
						de: 'Alle Mitarbeiterkonten erfordern einen zweiten Faktor.'
					}
				},
				{
					base: 'access-review',
					status: 'in_progress',
					title: { en: 'Quarterly access review', de: 'Vierteljährliche Zugriffsprüfung' },
					description: {
						en: 'Access rights are reviewed every quarter; the process is being automated.',
						de: 'Zugriffsrechte werden vierteljährlich geprüft; der Ablauf wird automatisiert.'
					}
				}
			]
		},
		{
			base: 'resilience',
			name: { en: 'Resilience', de: 'Ausfallsicherheit' },
			description: {
				en: 'How the service keeps running and recovers from failure.',
				de: 'Wie der Dienst weiterläuft und sich von Störungen erholt.'
			},
			controls: [
				{
					base: 'restore-test',
					status: 'planned',
					title: { en: 'Twice-yearly restore test', de: 'Halbjährlicher Wiederherstellungstest' },
					description: {
						en: 'A full restore from backup, planned for the next half-year.',
						de: 'Eine vollständige Wiederherstellung aus der Sicherung, geplant für das nächste Halbjahr.'
					}
				},
				{
					base: 'physical-media',
					status: 'not_applicable',
					title: { en: 'Physical media handling', de: 'Umgang mit physischen Datenträgern' },
					description: {
						en: 'We operate no physical data centres and hold no portable media.',
						de: 'Wir betreiben keine eigenen Rechenzentren und führen keine Wechseldatenträger.'
					}
				}
			]
		}
	];
	const controlGroups: PortalSeed['controlGroups'] = [];
	for (const [groupPosition, def] of groupDefs.entries()) {
		const [group] = await db
			.insert(controlGroup)
			.values({ slug: slug(def.base), position: groupPosition })
			.returning({ id: controlGroup.id, slug: controlGroup.slug });
		made.controlGroups.push(group!.id);
		await db.insert(controlGroupTranslation).values(
			(['en', 'de'] as const).map((locale) => ({
				groupId: group!.id,
				locale,
				name: def.name[locale],
				description: def.description[locale]
			}))
		);
		const controls: PortalSeed['controlGroups'][number]['controls'] = [];
		for (const [position, item] of def.controls.entries()) {
			const [row] = await db
				.insert(control)
				.values({
					slug: slug(item.base),
					groupId: group!.id,
					status: item.status,
					published: true,
					position
				})
				.returning({ id: control.id, slug: control.slug, status: control.status });
			controls.push(row!);
			await db.insert(controlTranslation).values(
				(['en', 'de'] as const).map((locale) => ({
					controlId: row!.id,
					locale,
					title: item.title[locale],
					description: item.description[locale]
				}))
			);
		}
		controlGroups.push({ id: group!.id, slug: group!.slug, controls });
	}

	const subprocessorDefs = [
		{
			base: 'nordhost',
			name: 'Nordhost Cloud GmbH',
			country: 'DE',
			region: 'Frankfurt am Main',
			hosting: 'Nordhost Cloud',
			purpose: {
				en: 'Hosting of the application and its database.',
				de: 'Hosting der Anwendung und ihrer Datenbank.'
			},
			data: { en: 'Customer account data, shipment data', de: 'Kundenkontodaten, Sendungsdaten' }
		},
		{
			base: 'mailbridge',
			name: 'Mailbridge Ltd',
			country: 'IE',
			region: 'Dublin',
			hosting: null,
			purpose: {
				en: 'Delivery of transactional email.',
				de: 'Versand transaktionaler E-Mails.'
			},
			data: { en: 'Email addresses, names', de: 'E-Mail-Adressen, Namen' }
		},
		{
			base: 'supportdesk',
			name: 'Supportdesk B.V.',
			country: 'NL',
			region: 'Amsterdam',
			hosting: null,
			purpose: {
				en: 'Customer support ticketing.',
				de: 'Ticketsystem für den Kundensupport.'
			},
			data: { en: 'Contact details, ticket content', de: 'Kontaktdaten, Ticketinhalte' }
		}
	];
	const subprocessors: PortalSeed['subprocessors'] = [];
	for (const [position, def] of subprocessorDefs.entries()) {
		const [row] = await db
			.insert(subprocessor)
			.values({
				slug: slug(def.base),
				name: def.name,
				legalEntity: def.name,
				country: def.country,
				region: def.region,
				hostingProvider: def.hosting,
				startedAt: new Date(now - 700 * DAY),
				published: true,
				position
			})
			.returning({ id: subprocessor.id, slug: subprocessor.slug });
		made.subprocessors.push(row!.id);
		subprocessors.push(row!);
		await db.insert(subprocessorTranslation).values(
			(['en', 'de'] as const).map((locale) => ({
				subprocessorId: row!.id,
				locale,
				purpose: def.purpose[locale],
				dataCategories: def.data[locale]
			}))
		);
	}

	const answerDefs: { base: string; public: boolean; q: Pair; a: Pair }[] = [
		{
			base: 'encryption',
			public: true,
			q: { en: 'Is customer data encrypted?', de: 'Werden Kundendaten verschlüsselt?' },
			a: {
				en: 'Yes, in transit with TLS 1.2 or newer and at rest with AES-256.',
				de: 'Ja, bei der Übertragung mit TLS 1.2 oder neuer und im Ruhezustand mit AES-256.'
			}
		},
		{
			base: 'data-location',
			public: true,
			q: { en: 'Where is data stored?', de: 'Wo werden Daten gespeichert?' },
			a: {
				en: 'In data centres in Germany. Subprocessors are listed on this page.',
				de: 'In Rechenzentren in Deutschland. Unterauftragsverarbeiter sind auf dieser Seite aufgeführt.'
			}
		},
		{
			base: 'incident-notice',
			public: true,
			q: {
				en: 'How quickly do you report a security incident?',
				de: 'Wie schnell melden Sie einen Sicherheitsvorfall?'
			},
			a: {
				en: 'Affected customers are notified within 48 hours of confirmation.',
				de: 'Betroffene Kunden werden innerhalb von 48 Stunden nach Bestätigung benachrichtigt.'
			}
		},
		{
			base: 'pentest',
			public: true,
			q: {
				en: 'Do you run penetration tests?',
				de: 'Führen Sie Penetrationstests durch?'
			},
			a: {
				en: 'Yearly, by an independent firm. A summary is available on request.',
				de: 'Jährlich durch ein unabhängiges Unternehmen. Eine Zusammenfassung erhalten Sie auf Anfrage.'
			}
		},
		{
			base: 'internal-escalation',
			public: false,
			q: { en: 'Who is on call for incidents?', de: 'Wer hat Bereitschaft bei Vorfällen?' },
			a: {
				en: 'The platform team rota; see the internal runbook.',
				de: 'Die Rufbereitschaft des Plattform-Teams; siehe internes Runbook.'
			}
		}
	];
	const [answerCategoryRow] = await db
		.insert(answerCategory)
		.values({ slug: slug('security') })
		.returning({ id: answerCategory.id });
	const answerCategoryId = answerCategoryRow!.id;
	made.answerCategories.push(answerCategoryId);
	await db.insert(answerCategoryTranslation).values([
		{ categoryId: answerCategoryId, locale: 'en', name: 'Security' },
		{ categoryId: answerCategoryId, locale: 'de', name: 'Sicherheit' }
	]);
	const publicIds: string[] = [];
	const publicSlugs: string[] = [];
	let internalId = '';
	for (const [position, def] of answerDefs.entries()) {
		const [row] = await db
			.insert(answer)
			.values({
				slug: slug(def.base),
				categoryId: answerCategoryId,
				published: def.public,
				tier: def.public ? 'public' : 'request',
				position
			})
			.returning({ id: answer.id, slug: answer.slug });
		made.answers.push(row!.id);
		if (def.public) {
			publicIds.push(row!.id);
			publicSlugs.push(row!.slug);
		} else internalId = row!.id;
		await db.insert(answerTranslation).values(
			(['en', 'de'] as const).map((locale) => ({
				answerId: row!.id,
				locale,
				question: def.q[locale],
				answer: def.a[locale]
			}))
		);
	}

	const updateDefs: { base: string; kind: string; days: number; title: Pair; body: Pair }[] = [
		{
			base: 'pentest-published',
			kind: 'document',
			days: 10,
			title: {
				en: 'Penetration test summary 2026 published',
				de: 'Zusammenfassung Penetrationstest 2026 veröffentlicht'
			},
			body: {
				en: 'The summary of this year’s external penetration test is available on request.',
				de: 'Die Zusammenfassung des diesjährigen externen Penetrationstests erhalten Sie auf Anfrage.'
			}
		},
		{
			base: 'new-subprocessor',
			kind: 'subprocessor',
			days: 40,
			title: {
				en: 'Supportdesk added as a subprocessor',
				de: 'Supportdesk als Unterauftragsverarbeiter ergänzt'
			},
			body: {
				en: 'Supportdesk B.V. now handles our customer support ticketing.',
				de: 'Supportdesk B.V. betreut nun unser Ticketsystem für den Kundensupport.'
			}
		},
		{
			base: 'iso-renewed',
			kind: 'certification',
			days: 120,
			title: { en: 'ISO/IEC 27001 certificate renewed', de: 'ISO/IEC-27001-Zertifikat erneuert' },
			body: {
				en: 'The certificate was renewed and is valid for three years.',
				de: 'Das Zertifikat wurde erneuert und ist drei Jahre gültig.'
			}
		},
		{
			base: 'tls-advisory',
			kind: 'advisory',
			days: 200,
			title: { en: 'Retirement of TLS 1.1', de: 'Abschaltung von TLS 1.1' },
			body: {
				en: 'Connections using TLS 1.1 are no longer accepted.',
				de: 'Verbindungen mit TLS 1.1 werden nicht mehr angenommen.'
			}
		}
	];
	const updates: PortalSeed['updates'] = [];
	for (const def of updateDefs) {
		const [row] = await db
			.insert(updatePost)
			.values({
				slug: slug(def.base),
				kind: def.kind,
				publishedAt: new Date(now - def.days * DAY)
			})
			.returning({ id: updatePost.id, slug: updatePost.slug, kind: updatePost.kind });
		made.updates.push(row!.id);
		updates.push(row!);
		await db.insert(updatePostTranslation).values(
			(['en', 'de'] as const).map((locale) => ({
				postId: row!.id,
				locale,
				title: def.title[locale],
				body: def.body[locale]
			}))
		);
	}

	return {
		suffix,
		certifications,
		categories,
		documents: { public: publicDoc, request: requestDoc, nda: ndaDoc },
		extraDocuments,
		controlGroups,
		subprocessors,
		answers: { categoryId: answerCategoryId, publicIds, publicSlugs, internalId },
		updates
	};
}

/**
 * Three published posture statements, one per link kind a visitor follows: a
 * portal section, a gated document from `seed`, and an external page. Kept out
 * of `seedPortal` so the specs that count panel rows decide whether they exist.
 * Deleting a statement cascades to its translations; nothing references it.
 */
export async function seedPostureStatements(
	db: Db,
	seed: PortalSeed
): Promise<{ hosting: string; pentest: string; privacy: string; ids: string[] }> {
	const defs = [
		{
			base: 'hosting',
			status: 'current',
			link: { linkKind: 'section', linkSection: 'subprocessors' },
			label: { en: 'Hosting', de: 'Hosting' },
			statement: {
				en: 'Germany only. No transfer outside the EU.',
				de: 'Ausschließlich in Deutschland. Keine Übermittlung außerhalb der EU.'
			}
		},
		{
			base: 'penetration-test',
			status: 'on_request',
			link: { linkKind: 'document', linkDocumentId: seed.documents.request.id },
			label: { en: 'Penetration test', de: 'Penetrationstest' },
			statement: {
				en: 'Independent test completed this year.',
				de: 'Unabhängiger Test in diesem Jahr abgeschlossen.'
			}
		},
		{
			base: 'privacy',
			status: 'none',
			link: { linkKind: 'url', linkUrl: 'https://privacy.nordwind.example/' },
			label: { en: 'Privacy', de: 'Datenschutz' },
			statement: {
				en: 'Personal data is processed under the GDPR.',
				de: 'Personenbezogene Daten werden nach der DSGVO verarbeitet.'
			}
		}
	] as const;

	// As the console would leave them: published means shown, so the three
	// must fit in the home page's six, and each takes a position of its own
	// after every existing one, as a publish appends.
	const shown = await db.$count(postureStatement, eq(postureStatement.published, true));
	if (shown + defs.length > MAX_PUBLIC_POSTURE_STATEMENTS) {
		throw new Error(
			`seedPostureStatements: ${shown} statements are already published, and the home page shows ${MAX_PUBLIC_POSTURE_STATEMENTS}`
		);
	}
	const [{ last } = { last: -1 }] = await db
		.select({ last: sql<number>`coalesce(max(${postureStatement.position}), -1)` })
		.from(postureStatement);
	const slugs: Record<string, string> = {};
	const ids: string[] = [];
	for (const [index, def] of defs.entries()) {
		const position = Number(last) + 1 + index;
		const [row] = await db
			.insert(postureStatement)
			.values({
				slug: `${def.base}-${seed.suffix}`,
				status: def.status,
				...def.link,
				published: true,
				position
			})
			.returning({ id: postureStatement.id, slug: postureStatement.slug });
		ids.push(row!.id);
		slugs[def.base] = row!.slug;
		await db.insert(postureStatementTranslation).values(
			(['en', 'de'] as const).map((locale) => ({
				statementId: row!.id,
				locale,
				label: def.label[locale],
				statement: def.statement[locale]
			}))
		);
	}
	return {
		hosting: slugs.hosting!,
		pentest: slugs['penetration-test']!,
		privacy: slugs.privacy!,
		ids
	};
}

export async function cleanupPostureStatements(db: Db, ids: string[]): Promise<void> {
	if (ids.length > 0) await db.delete(postureStatement).where(inArray(postureStatement.id, ids));
}

/**
 * Deletes exactly what `seedPortal` made, children before parents.
 *
 * The referencing set, enumerated before writing this (CLAUDE.md):
 * - document: document_translation, document_file, control_evidence,
 *   access_request_document, access_grant_document and document_group, all
 *   `cascade`; certification.certificate_document_id is `set null`.
 * - document_category: document (`cascade`), document_category_translation (`cascade`).
 * - certification: certification_translation (`cascade`).
 * - control_group: control (`cascade`), which cascades control_translation and
 *   control_evidence; control_group_translation (`cascade`).
 * - subprocessor: subprocessor_translation and update_post_subprocessor (`cascade`).
 * - answer: answer_translation, answer_variant, answer_outcome,
 *   answer_reference and answer_framework_ref (`cascade`).
 * - answer_category: answer (`restrict`, so it is deleted after its answers)
 *   and answer_category_translation (`cascade`).
 * - update_post: update_post_translation and update_post_subprocessor (`cascade`).
 * Everything above but answer_category's answers cascades, so a row a spec adds beneath a seeded one (a grant
 * on a seeded document, say) goes with it; the order below still names parents
 * after children so a later non-cascading reference fails here and not silently.
 */
export async function cleanupPortal(db: Db, seed: PortalSeed): Promise<void> {
	await deleteSeeded(db, {
		categories: seed.categories.map((item) => item.id),
		documents: [
			seed.documents.public.id,
			seed.documents.request.id,
			seed.documents.nda.id,
			...seed.extraDocuments.map((item) => item.id)
		],
		certifications: seed.certifications.map((item) => item.id),
		controlGroups: seed.controlGroups.map((item) => item.id),
		subprocessors: seed.subprocessors.map((item) => item.id),
		answerCategories: [seed.answers.categoryId],
		answers: [...seed.answers.publicIds, seed.answers.internalId],
		updates: seed.updates.map((item) => item.id)
	});
}

/**
 * Shared by `cleanupPortal` and a failed `seedPortal`, which may have written any
 * prefix of the seed: an empty list is skipped rather than sent as `IN ()`.
 */
async function deleteSeeded(db: Db, ids: SeededIds): Promise<void> {
	// The files' bytes live outside the database, so their keys are read first and
	// the objects deleted last: a row is never left naming an object that is gone,
	// which a page another worker is drawing meanwhile would answer with a 500.
	const files =
		ids.documents.length > 0
			? await db
					.select({ storageKey: documentFile.storageKey })
					.from(documentFile)
					.where(inArray(documentFile.documentId, ids.documents))
			: [];

	if (ids.updates.length > 0)
		await db.delete(updatePost).where(inArray(updatePost.id, ids.updates));
	if (ids.subprocessors.length > 0) {
		await db.delete(subprocessor).where(inArray(subprocessor.id, ids.subprocessors));
	}
	if (ids.answers.length > 0) await db.delete(answer).where(inArray(answer.id, ids.answers));
	if (ids.answerCategories.length > 0) {
		await db.delete(answerCategory).where(inArray(answerCategory.id, ids.answerCategories));
	}
	if (ids.controlGroups.length > 0) {
		await db.delete(controlGroup).where(inArray(controlGroup.id, ids.controlGroups));
	}
	if (ids.certifications.length > 0) {
		await db.delete(certification).where(inArray(certification.id, ids.certifications));
	}
	if (ids.documents.length > 0)
		await db.delete(document).where(inArray(document.id, ids.documents));
	if (ids.categories.length > 0) {
		await db.delete(documentCategory).where(inArray(documentCategory.id, ids.categories));
	}

	const store = storage();
	for (const file of files) await store.delete(file.storageKey);
}
