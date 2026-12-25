import remarkStringify from 'remark-stringify';
import { unified } from 'unified';
import type { BlockContent, Heading, Link, List, ListItem, Paragraph, Root, Text } from 'mdast';
import { DEFAULT_ORGANIZATION_NAME } from '../../content-types';
import { countryName } from '../../countries';
import { fileValidity, formatDay } from '../../format';
import { endonym, languageName, localizePath } from '../../i18n/locale';
import { firstSentence } from '../../markdown/plain';
import { m } from '../../paraglide/messages.js';
import { documentAction } from '../../portal/document-action';
import { postureLink } from '../../portal/posture-link';
import type { PagePath } from '../../page-path';
import { PORTAL_SECTIONS, type PortalSectionKey } from '../../portal/sections';
import type { PortalShell } from '../../portal/shell';
import type { PublicCertification, PublicPostureStatement } from '../../portal/stand';
import { controlStatusLabel, tierLabel, updateKindLabel, VALIDITY_PILL } from '../../portal/words';
import type { PublicAnswerGroup } from './answers';
import type { Branding } from './branding';
import type { PublicControlGroup } from './controls';
import type { PublicDocument, PublicDocumentCategory } from './documents';
import type { PublicSubprocessor } from './subprocessors';
import type { PublicUpdate } from './updates';

export interface LlmsTxtContent {
	baseUrl: string;
	locale: string;
	locales: readonly string[];
	branding: Branding;
	shell: PortalShell;
	lastUpdated: Date | null;
	certifications: PublicCertification[];
	posture: PublicPostureStatement[];
	documents: PublicDocumentCategory[];
	controls: PublicControlGroup[];
	subprocessors: { current: PublicSubprocessor[]; former: PublicSubprocessor[] };
	answers: PublicAnswerGroup[];
	updates: PublicUpdate[];
}

type Part = string | Link | null | undefined | false;

const serializer = unified().use(remarkStringify, { bullet: '-', resourceLink: true });

const text = (value: string): Text => ({ type: 'text', value });

const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();

const paragraph = (...parts: Part[]): Paragraph => ({
	type: 'paragraph',
	children: parts
		.filter((part): part is string | Link => Boolean(part))
		.flatMap((part, index) => [
			...(index > 0 ? [text(' ')] : []),
			typeof part === 'string' ? text(oneLine(part)) : part
		])
});

/** `[name](url): notes`, the form llms.txt gives an entry. */
const entry = (name: Link, ...notes: Part[]): Paragraph => {
	const { children } = paragraph(...notes);
	return {
		type: 'paragraph',
		children: children.length > 0 ? [name, text(': '), ...children] : [name]
	};
};

const heading = (depth: Heading['depth'], value: string): Heading => ({
	type: 'heading',
	depth,
	children: [text(oneLine(value))]
});

const item = (...children: BlockContent[]): ListItem => ({
	type: 'listItem',
	spread: false,
	children
});

const list = (children: ListItem[]): List => ({
	type: 'list',
	ordered: false,
	spread: false,
	children
});

const sentence = (value: string) => (/[.!?…]$/.test(value.trim()) ? value : `${value.trim()}.`);

const labelled = (label: string, value: string) => sentence(`${label}: ${value}`);

export function renderLlmsTxt(content: LlmsTxtContent, now = new Date()): string {
	const { baseUrl, locale, branding, shell } = content;

	const link = (label: string, href: string): Link => ({
		type: 'link',
		url: href.startsWith('/') ? `${baseUrl}${href}` : href,
		children: [text(oneLine(label))]
	});
	const page = (path: PagePath) => localizePath(path, locale);
	const day = (date: Date) => formatDay(date, locale);

	const onlyIn = (isFallback: boolean, textLocale: string) =>
		isFallback && m.content_fallback_notice({ language: languageName(textLocale, locale) });

	const fileOnlyIn = (fallbackLocale: string | null) =>
		fallbackLocale !== null && onlyIn(true, fallbackLocale);

	/** In the heading, as on the pages: a line below it would speak for the whole group. */
	const groupHeading = (name: string, isFallback: boolean, nameLocale: string) => {
		const notice = onlyIn(isFallback, nameLocale);
		return heading(3, notice ? `${name} (${notice})` : name);
	};

	const blocks: Root['children'] = [
		heading(
			1,
			branding.homeTitle[locale] ??
				(branding.organizationName === DEFAULT_ORGANIZATION_NAME
					? m.portal_home_title_we()
					: m.portal_home_title({ organisation: branding.organizationName }))
		),
		{
			type: 'blockquote',
			children: [paragraph(branding.homeLead[locale] ?? m.portal_home_description())]
		},
		paragraph(
			link(m.nav_overview(), page('/')),
			content.lastUpdated && `${m.portal_home_last_updated()} ${day(content.lastUpdated)}`
		)
	];

	const others = content.locales.filter((other) => other !== locale);
	if (others.length > 0) {
		blocks.push(
			paragraph(...others.map((other) => link(endonym(other), localizePath('/llms.txt', other))))
		);
	}

	const section = (key: PortalSectionKey, description: string, body: () => Root['children']) => {
		if (!shell.sections.includes(key)) return;
		const { path, label } = PORTAL_SECTIONS.find((candidate) => candidate.key === key)!;
		blocks.push(heading(2, label()), entry(link(label(), page(path)), description), ...body());
	};

	const certification = (row: PublicCertification) =>
		item(
			paragraph(
				labelled(row.framework, VALIDITY_PILL[fileValidity(row, now)].label()),
				`${m.portal_home_stand_scope()} ${sentence(row.scope)}`,
				onlyIn(row.isScopeFallback, row.scopeLocale),
				row.issuer && m.portal_home_stand_audited({ issuer: row.issuer }),
				row.validUntil && m.portal_home_stand_valid_until({ date: day(row.validUntil) }),
				row.certificateFileId !== null &&
					link(m.certifications_certificate(), `/api/documents/${row.certificateFileId}`),
				fileOnlyIn(row.certificateFallbackLocale)
			)
		);

	const statement = (row: PublicPostureStatement) => {
		const absent = row.link?.kind === 'section' && !shell.sections.includes(row.link.section);
		const target = absent ? null : postureLink(row.link, locale);
		return item(
			paragraph(
				labelled(row.label, row.statement),
				onlyIn(row.isTranslationFallback, row.translationLocale),
				row.status === 'current' && sentence(m.documents_status_current()),
				row.status === 'on_request' && sentence(tierLabel('request', 'list')),
				target && link(target.text, target.href),
				row.link?.kind === 'document' && fileOnlyIn(row.link.fileFallbackLocale)
			)
		);
	};

	const documentItem = (row: PublicDocument) => {
		const dated = row.file && (row.file.validFrom || row.file.validUntil) ? row.file : null;
		const action = documentAction(
			{ id: row.id, tier: row.tier, fileId: row.file?.id ?? null },
			locale
		);
		return item(
			entry(
				link(row.title, `${page('/documents')}#document-${row.slug}`),
				sentence(tierLabel(row.tier, 'list')),
				row.summary && sentence(row.summary),
				onlyIn(row.isTranslationFallback, row.translationLocale),
				dated && sentence(VALIDITY_PILL[fileValidity(dated, now)].label()),
				dated?.validUntil && sentence(m.documents_valid_until({ date: day(dated.validUntil) })),
				sentence(`${m.portal_home_col_updated()} ${day(row.updatedAt)}`),
				action &&
					link(
						action.kind === 'download'
							? m.portal_home_download_pdf()
							: m.documents_request_access(),
						action.href
					),
				row.file && onlyIn(row.isFileFallback, row.file.locale)
			)
		);
	};

	const subprocessorItem = (row: PublicSubprocessor) =>
		item(
			entry(
				link(row.name, `${page('/subprocessors')}#subprocessor-${row.slug}`),
				row.legalEntity !== row.name && sentence(row.legalEntity),
				labelled(m.portal_subprocessors_col_purpose(), row.purpose),
				labelled(m.portal_subprocessors_col_data(), row.dataCategories),
				onlyIn(row.isPurposeFallback, row.purposeLocale),
				labelled(
					m.portal_subprocessors_col_where(),
					`${countryName(row.country, locale)}, ${row.region}`
				),
				row.startedAt &&
					sentence(
						(row.startedAt > now ? m.subprocessors_from : m.subprocessors_since)({
							date: day(row.startedAt)
						})
					),
				row.endedAt && sentence(m.subprocessors_until({ date: day(row.endedAt) })),
				row.dpaUrl && link(m.portal_subprocessors_agreement_link(), row.dpaUrl)
			)
		);

	if (content.certifications.length > 0 || content.posture.length > 0) {
		blocks.push(
			heading(2, m.portal_home_stand_title()),
			list([...content.certifications.map(certification), ...content.posture.map(statement)])
		);
	}

	section('documents', m.portal_documents_description(), () =>
		content.documents.flatMap((category) => [
			groupHeading(category.name, category.isNameFallback, category.nameLocale),
			list(category.documents.map(documentItem))
		])
	);

	section('controls', m.portal_controls_description(), () =>
		content.controls.flatMap((group) => [
			groupHeading(group.name, group.isNameFallback, group.nameLocale),
			...(group.description ? [paragraph(group.description)] : []),
			list(
				group.controls.map((row) =>
					item(
						entry(
							link(row.title, `${page('/controls')}#control-${row.slug}`),
							sentence(controlStatusLabel(row.status)),
							row.description && sentence(row.description),
							onlyIn(row.isTranslationFallback, row.translationLocale)
						)
					)
				)
			)
		])
	);

	section('subprocessors', m.portal_subprocessors_description(), () => {
		const { current, former } = content.subprocessors;
		return [
			...(current.length > 0 ? [list(current.map(subprocessorItem))] : []),
			...(former.length > 0
				? [heading(3, m.portal_subprocessors_former_title()), list(former.map(subprocessorItem))]
				: [])
		];
	});

	section('faq', m.portal_questions_description(), () =>
		content.answers.flatMap((group) => [
			groupHeading(group.name, group.isFallback, group.nameLocale),
			list(
				group.answers.map((row) =>
					item(
						entry(
							link(row.question, `${page('/faq')}#question-${row.slug}`),
							onlyIn(row.isTranslationFallback, row.translationLocale)
						),
						...row.answer
							.split(/\n\s*\n/)
							.filter((part) => part.trim() !== '')
							.map((part): Paragraph => ({ type: 'paragraph', children: [text(part.trim())] }))
					)
				)
			)
		])
	);

	section('updates', m.portal_updates_description(), () => [
		list(
			content.updates.map((row) =>
				item(
					entry(
						link(row.title, `${page('/updates')}#update-${row.slug}`),
						sentence(`${updateKindLabel(row.kind)}, ${day(row.publishedAt)}`),
						firstSentence(row.body, row.translationLocale),
						onlyIn(row.isTranslationFallback, row.translationLocale)
					)
				)
			)
		)
	]);

	if (shell.sections.length === 0 && content.certifications.length + content.posture.length === 0) {
		blocks.push(paragraph(m.portal_no_sections()));
	}

	const contacts = [
		shell.hasGatedDocuments && link(m.portal_request_title(), page('/request')),
		!shell.mailOff &&
			shell.topics.length > 0 &&
			link(m.portal_footer_subscribe(), page('/subscribe')),
		branding.contactEmail &&
			link(m.portal_questions_contact_link(), `mailto:${branding.contactEmail}`),
		branding.securityContactEmail &&
			link(
				m.portal_footer_security(),
				branding.vulnerabilityPolicyUrl ?? `mailto:${branding.securityContactEmail}`
			),
		branding.statusPageUrl && link(m.portal_footer_status(), branding.statusPageUrl),
		branding.imprintUrl && link(m.portal_imprint(), branding.imprintUrl),
		branding.privacyUrl && link(m.portal_privacy(), branding.privacyUrl)
	].filter((contact): contact is Link => typeof contact === 'object' && contact !== null);
	if (contacts.length > 0) {
		blocks.push(
			heading(2, m.portal_llms_contact()),
			list(contacts.map((contact) => item(paragraph(contact))))
		);
	}

	return serializer.stringify({ type: 'root', children: blocks });
}
