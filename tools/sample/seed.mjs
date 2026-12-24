import { PDFDocument, StandardFonts } from 'pdf-lib';
import { MAX_PUBLIC_POSTURE_STATEMENTS } from '../../src/lib/content-types.ts';

const origin = (process.env.SAMPLE_BASE_URL ?? process.env.BASE_URL ?? '').replace(/\/$/, '');
const TOKEN = process.env.SAMPLE_TOKEN;
if (!origin || !TOKEN) {
	throw new Error('Set SAMPLE_TOKEN, and SAMPLE_BASE_URL or BASE_URL, for a running instance.');
}
// The content claims certifications nobody holds, so it must never reach a real portal.
if (!/^(localhost|127\.0\.0\.1|\[::1\]|.+\.ts\.net)$/.test(new URL(origin).hostname)) {
	throw new Error(`${origin} is neither this machine nor a tailnet host; refusing to seed it.`);
}
const BASE = `${origin}/api/v2`;

// Stays under the default API_RATE_LIMIT_PER_MINUTE of 120.
const PAUSE_MS = 520;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, path, body, headers = {}) {
	await sleep(PAUSE_MS);
	const init = { method, headers: { authorization: `Bearer ${TOKEN}`, ...headers } };
	if (body instanceof FormData) init.body = body;
	else if (body !== undefined) {
		init.body = JSON.stringify(body);
		init.headers['content-type'] = 'application/json';
	}
	const res = await fetch(BASE + path, init);
	const text = await res.text();
	if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
	return { data: text ? JSON.parse(text) : null, etag: res.headers.get('etag') };
}

async function ensure(prefix, slug, body) {
	const { data } = await call('GET', prefix);
	const rows = Array.isArray(data) ? data : (data.items ?? data.rows ?? []);
	const found = rows.find((row) => row.slug === slug);
	if (found) return found;
	const created = await call('POST', prefix, { slug, ...body });
	console.log(`created ${prefix}/${slug}`);
	return created.data;
}

async function update(path, body) {
	if (body.published === true) await update(path, { ...body, published: false });
	const { etag } = await call('GET', path);
	return call('PUT', path, body, { 'if-match': etag });
}

const t = (en, de) => ({ en, de });

async function pdf(title, lines) {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const bold = await doc.embedFont(StandardFonts.HelveticaBold);
	for (let n = 1; n <= 2; n++) {
		const page = doc.addPage([595, 842]);
		page.drawText(title, { x: 56, y: 760, size: 22, font: bold });
		page.drawText(`Sample document - page ${n} of 2`, { x: 56, y: 732, size: 10, font });
		lines.forEach((line, i) => page.drawText(line, { x: 56, y: 690 - i * 20, size: 12, font }));
	}
	return new Blob([await doc.save()], { type: 'application/pdf' });
}

const groups = {};
for (const [slug, en, de] of [
	['access-control', 'Access control', 'Zugriffskontrolle'],
	['data-protection', 'Data protection', 'Datenschutz'],
	['operations', 'Operations', 'Betrieb']
]) {
	groups[slug] = await ensure('/control-groups', slug, {
		translations: t({ name: en }, { name: de })
	});
}

const controls = [
	[
		'sso-mfa',
		'access-control',
		'implemented',
		'Single sign-on with MFA',
		'Staff sign in through the identity provider, with a second factor required for every account.',
		'Single Sign-on mit MFA',
		'Mitarbeitende melden sich über den Identitätsanbieter an; ein zweiter Faktor ist für jedes Konto Pflicht.'
	],
	[
		'least-privilege',
		'access-control',
		'implemented',
		'Least-privilege access',
		'Production access is granted per role and reviewed every quarter.',
		'Minimale Berechtigungen',
		'Produktionszugriff wird rollenbasiert vergeben und vierteljährlich überprüft.'
	],
	[
		'access-offboarding',
		'access-control',
		'in_progress',
		'Automated offboarding',
		'Accounts are deactivated automatically when someone leaves.',
		'Automatisiertes Offboarding',
		'Konten werden beim Austritt automatisch deaktiviert.'
	],
	[
		'encryption-at-rest',
		'data-protection',
		'implemented',
		'Encryption at rest',
		'Customer data is encrypted at rest with AES-256.',
		'Verschlüsselung ruhender Daten',
		'Kundendaten werden im Ruhezustand mit AES-256 verschlüsselt.'
	],
	[
		'encryption-in-transit',
		'data-protection',
		'implemented',
		'Encryption in transit',
		'All connections use TLS 1.2 or newer.',
		'Verschlüsselung bei der Übertragung',
		'Alle Verbindungen nutzen TLS 1.2 oder neuer.'
	],
	[
		'data-retention',
		'data-protection',
		'planned',
		'Configurable data retention',
		'Customers will be able to set their own retention periods.',
		'Konfigurierbare Aufbewahrung',
		'Kunden können künftig eigene Aufbewahrungsfristen festlegen.'
	],
	[
		'backups',
		'operations',
		'implemented',
		'Daily backups',
		'Backups run daily, are encrypted, and a restore is tested every month.',
		'Tägliche Backups',
		'Backups laufen täglich, sind verschlüsselt und werden monatlich per Wiederherstellung getestet.'
	],
	[
		'incident-response',
		'operations',
		'implemented',
		'Incident response',
		'A documented process with an on-call rotation; customers are told about incidents that affect them.',
		'Reaktion auf Vorfälle',
		'Ein dokumentierter Prozess mit Rufbereitschaft; betroffene Kunden werden über Vorfälle informiert.'
	],
	[
		'pen-testing',
		'operations',
		'implemented',
		'Annual penetration test',
		'An independent firm tests the application and infrastructure once a year.',
		'Jährlicher Penetrationstest',
		'Ein unabhängiges Unternehmen prüft Anwendung und Infrastruktur einmal im Jahr.'
	]
];
for (const [slug, group, status, en, enD, de, deD] of controls) {
	const row = await ensure('/controls', slug, {
		groupId: groups[group].id,
		status,
		translations: t({ title: en, description: enD }, { title: de, description: deD })
	});
	if (!row.published)
		await update(`/controls/${row.id}`, {
			slug,
			groupId: groups[group].id,
			status,
			published: true,
			evidence: [],
			ownerStaffId: null,
			reviewIntervalDays: null
		});
}

const categories = {};
for (const [slug, en, de] of [
	['policies', 'Policies', 'Richtlinien'],
	['reports', 'Reports', 'Berichte'],
	['contracts', 'Contracts', 'Verträge']
]) {
	categories[slug] = await ensure('/document-categories', slug, {
		translations: t({ name: en }, { name: de })
	});
}

const documents = [
	[
		'security-whitepaper',
		'policies',
		'public',
		'Security whitepaper',
		'How we build, run and secure the product.',
		'Sicherheits-Whitepaper',
		'Wie wir das Produkt entwickeln, betreiben und absichern.'
	],
	[
		'information-security-policy',
		'policies',
		'request',
		'Information security policy',
		'The policy our security management system rests on.',
		'Informationssicherheitsrichtlinie',
		'Die Richtlinie, auf der unser Sicherheitsmanagement beruht.'
	],
	[
		'pentest-summary',
		'reports',
		'request',
		'Penetration test summary',
		'Summary of the latest independent penetration test.',
		'Zusammenfassung des Penetrationstests',
		'Zusammenfassung des letzten unabhängigen Penetrationstests.'
	],
	[
		'soc2-report',
		'reports',
		'nda',
		'SOC 2 Type II report',
		'The full auditor report for the last period.',
		'SOC-2-Typ-II-Bericht',
		'Der vollständige Prüfbericht für den letzten Zeitraum.'
	],
	[
		'dpa',
		'contracts',
		'public',
		'Data processing agreement',
		'Our standard agreement under Art. 28 GDPR.',
		'Auftragsverarbeitungsvertrag',
		'Unser Standardvertrag nach Art. 28 DSGVO.'
	]
];
const docs = {};
for (const [slug, category, tier, en, enS, de, deS] of documents) {
	const row = await ensure('/documents', slug, {
		categoryId: categories[category].id,
		tier,
		translations: t({ title: en, summary: enS }, { title: de, summary: deS })
	});
	docs[slug] = row;
	const { data: current } = await call('GET', `/documents/${row.id}`);
	for (const [locale, title, summary] of [
		['en', en, enS],
		['de', de, deS]
	]) {
		if (current.files.some((file) => file.locale === locale)) continue;
		const form = new FormData();
		form.append(
			'file',
			await pdf(title.replace(/[^\x20-\x7e]/g, '?'), [summary.replace(/[^\x20-\x7e]/g, '?')]),
			`${slug}-${locale}.pdf`
		);
		form.append('locale', locale);
		await call('POST', `/documents/${row.id}/files`, form);
	}
	if (current.status !== 'published') {
		const { etag } = await call('GET', `/documents/${row.id}`);
		await call('PUT', `/documents/${row.id}/status`, { status: 'published' }, { 'if-match': etag });
	}
}

for (const [slug, framework, issuer, from, until, en, de] of [
	[
		'iso-27001',
		'ISO/IEC 27001:2022',
		'Example Certification GmbH',
		'2026-03-01',
		'2029-02-28',
		'Development and operation of the platform, all locations.',
		'Entwicklung und Betrieb der Plattform, alle Standorte.'
	],
	[
		'soc-2-type-ii',
		'SOC 2 Type II',
		'Example Audit LLP',
		'2025-10-01',
		'2026-09-30',
		'Security, availability and confidentiality.',
		'Sicherheit, Verfügbarkeit und Vertraulichkeit.'
	]
]) {
	const row = await ensure('/certifications', slug, {
		framework,
		issuer,
		translations: t({ scope: en }, { scope: de })
	});
	if (!row.published)
		await update(`/certifications/${row.id}`, {
			slug,
			framework,
			issuer,
			published: true,
			certificateDocumentId: null,
			ownerStaffId: null,
			reviewIntervalDays: null,
			validFrom: from,
			validUntil: until
		});
}

for (const [slug, name, legal, country, region, domain, enP, enC, deP, deC] of [
	[
		'nimbus-cloud',
		'Nimbus Cloud',
		'Nimbus Cloud GmbH',
		'DE',
		'Frankfurt',
		'nimbus-cloud.example',
		'Hosting and databases',
		'All customer data',
		'Hosting und Datenbanken',
		'Alle Kundendaten'
	],
	[
		'postlane',
		'Postlane',
		'Postlane Ltd.',
		'IE',
		'Dublin',
		'postlane.example',
		'Transactional email',
		'Names and email addresses',
		'Transaktionale E-Mails',
		'Namen und E-Mail-Adressen'
	],
	[
		'lumen-analytics',
		'Lumen Analytics',
		'Lumen Analytics Inc.',
		'US',
		'Oregon',
		'lumen-analytics.example',
		'Product analytics',
		'Pseudonymised usage data',
		'Produktanalyse',
		'Pseudonymisierte Nutzungsdaten'
	]
]) {
	const row = await ensure('/subprocessors', slug, {
		name,
		legalEntity: legal,
		country,
		region,
		domain,
		translations: t({ purpose: enP, dataCategories: enC }, { purpose: deP, dataCategories: deC })
	});
	if (!row.published)
		await update(`/subprocessors/${row.id}`, {
			slug,
			name,
			legalEntity: legal,
			country,
			region,
			domain,
			published: true,
			hostingProvider: null,
			dpaUrl: null,
			startedAt: '2025-01-15',
			endedAt: null,
			ownerStaffId: null,
			reviewIntervalDays: null
		});
}

const posture = [
	[
		'hosting',
		'section',
		'subprocessors',
		'Hosting',
		'Hosted in the EU, in Frankfurt.',
		'Hosting',
		'Gehostet in der EU, in Frankfurt.'
	],
	[
		'encryption',
		'section',
		'controls',
		'Encryption',
		'Data is encrypted in transit and at rest.',
		'Verschlüsselung',
		'Daten sind bei der Übertragung und im Ruhezustand verschlüsselt.'
	],
	[
		'certified',
		'none',
		null,
		'Certified',
		'ISO/IEC 27001 certified, SOC 2 Type II audited.',
		'Zertifiziert',
		'Nach ISO/IEC 27001 zertifiziert, nach SOC 2 Typ II geprüft.'
	],
	[
		'gdpr',
		'document',
		'dpa',
		'GDPR',
		'A data processing agreement is available to every customer.',
		'DSGVO',
		'Ein Auftragsverarbeitungsvertrag steht allen Kunden zur Verfügung.'
	]
];
const { data: statements } = await call('GET', '/posture');
let places = MAX_PUBLIC_POSTURE_STATEMENTS - statements.filter((row) => row.published).length;
for (const [slug, linkKind, link, en, enS, de, deS] of posture) {
	const row = await ensure('/posture', slug, {
		translations: t({ label: en, statement: enS }, { label: de, statement: deS })
	});
	if (!row.published && places-- > 0)
		await update(`/posture/${row.id}`, {
			slug,
			status: 'current',
			linkKind,
			linkDocumentId: linkKind === 'document' ? docs[link].id : null,
			linkSection: linkKind === 'section' ? link : null,
			linkUrl: null,
			published: true
		});
}

const answerCategories = {};
for (const [slug, en, de] of [
	['security', 'Security', 'Sicherheit'],
	['privacy', 'Privacy', 'Datenschutz']
]) {
	answerCategories[slug] = await ensure('/answer-categories', slug, {
		translations: t({ name: en }, { name: de })
	});
}
for (const [slug, category, tier, enQ, enA, deQ, deA] of [
	[
		'where-is-data-stored',
		'privacy',
		'public',
		'Where is customer data stored?',
		'In data centres in Frankfurt, Germany. Backups stay in the EU.',
		'Wo werden Kundendaten gespeichert?',
		'In Rechenzentren in Frankfurt am Main. Backups bleiben in der EU.'
	],
	[
		'is-data-encrypted',
		'security',
		'public',
		'Is data encrypted?',
		'Yes. TLS 1.2 or newer in transit and AES-256 at rest.',
		'Werden Daten verschlüsselt?',
		'Ja. TLS 1.2 oder neuer bei der Übertragung und AES-256 im Ruhezustand.'
	],
	[
		'do-you-support-sso',
		'security',
		'public',
		'Do you support single sign-on?',
		'Yes, through OpenID Connect with any standards-compliant identity provider.',
		'Unterstützen Sie Single Sign-on?',
		'Ja, über OpenID Connect mit jedem standardkonformen Identitätsanbieter.'
	],
	[
		'how-are-incidents-reported',
		'security',
		'public',
		'How do you report security incidents?',
		'Affected customers are informed by email without undue delay, with what happened and what we are doing.',
		'Wie melden Sie Sicherheitsvorfälle?',
		'Betroffene Kunden werden unverzüglich per E-Mail informiert: was passiert ist und was wir tun.'
	],
	[
		'data-deletion',
		'privacy',
		'public',
		'What happens to our data when the contract ends?',
		'It is deleted within 30 days of the end of the contract; backups expire after a further 30 days.',
		'Was geschieht mit unseren Daten nach Vertragsende?',
		'Sie werden innerhalb von 30 Tagen nach Vertragsende gelöscht; Backups laufen nach weiteren 30 Tagen aus.'
	],
	[
		'pentest-findings',
		'security',
		'request',
		'Were there critical findings in the last penetration test?',
		'No critical or high findings. Two medium findings were fixed within two weeks.',
		'Gab es kritische Befunde im letzten Penetrationstest?',
		'Keine kritischen oder hohen Befunde. Zwei mittlere Befunde wurden binnen zwei Wochen behoben.'
	]
]) {
	const row = await ensure('/answers', slug, {
		categoryId: answerCategories[category].id,
		tier,
		translations: t({ question: enQ, answer: enA }, { question: deQ, answer: deA })
	});
	if (!row.published)
		await update(`/answers/${row.id}`, {
			slug,
			categoryId: answerCategories[category].id,
			published: true,
			tier,
			ownerStaffId: null,
			reviewIntervalDays: null
		});
}

for (const [slug, kind, at, enT, enB, deT, deB] of [
	[
		'soc-2-report-2026',
		'certification',
		'2026-11-18T09:00:00Z',
		'SOC 2 Type II report for 2026 available',
		'The report for October 2025 to September 2026 is available on request under NDA.',
		'SOC-2-Typ-II-Bericht für 2026 verfügbar',
		'Der Bericht für Oktober 2025 bis September 2026 ist auf Anfrage unter NDA erhältlich.'
	],
	[
		'new-dpa-version',
		'document',
		'2026-12-08T09:00:00Z',
		'Updated data processing agreement',
		'The agreement now lists Lumen Analytics as a subprocessor. Nothing else changed.',
		'Aktualisierter Auftragsverarbeitungsvertrag',
		'Der Vertrag führt nun Lumen Analytics als Unterauftragsverarbeiter auf. Sonst hat sich nichts geändert.'
	],
	[
		'tls-10-11-retired',
		'advisory',
		null,
		'TLS 1.0 and 1.1 switched off',
		'Connections now need TLS 1.2 or newer. (An unpublished draft.)',
		'TLS 1.0 und 1.1 abgeschaltet',
		'Verbindungen benötigen jetzt TLS 1.2 oder neuer. (Ein unveröffentlichter Entwurf.)'
	]
]) {
	const row = await ensure('/updates', slug, {
		kind,
		translations: t({ title: enT, body: enB }, { title: deT, body: deB })
	});
	if (at && !row.publishedAt)
		await update(`/updates/${row.id}`, { slug, kind, publishedAt: at, subprocessors: [] });
}

const { data: listedDocuments } = await call('GET', '/documents');
if (listedDocuments.every((row) => row.pinPosition === null))
	await call('PUT', '/documents/pins', {
		pinned: [docs['security-whitepaper'].id, docs['dpa'].id, docs['soc2-report'].id]
	});

console.log('done');
