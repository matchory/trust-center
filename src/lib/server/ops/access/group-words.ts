import { m } from '#lib/paraglide/messages.js';
import { asc, inArray } from 'drizzle-orm';
import { listGroups } from '../../access/groups';
import { groupByKey } from '../../collections';
import type { Db } from '../../db';
import { accessGroup, ndaTemplate, ndaTemplateTranslation } from '../../db/schema';
import { named, requireVersions } from '../content/shared';
import type { Locale } from '../sentences';

interface Named {
	id: string;
	slug: string;
	names: Record<string, string>;
}

type Label = (locale: Locale) => string;

/** A document group as a pending sentence speaks of it, and the version it was read at. */
export interface GroupWords {
	id: string;
	updatedAt: Date;
	label: Label;
	/** What it would be called with these names. */
	labelAs: (names: Record<string, string>, language: string) => string;
	agreement: Label;
}

/** Without what a reader does not see: two names that look the same are the same. */
const seen = (label: string) =>
	label
		.normalize('NFKC')
		.replace(/\p{Cf}/gu, '')
		.toLowerCase();

/** With the slug where another row reads the same. */
function calledAmong(rows: readonly Named[], row: Named, language: string): string {
	const label = named(row.names, language, row.slug);
	const twin = rows.some(
		(other) => other.id !== row.id && seen(named(other.names, language, other.slug)) === seen(label)
	);
	return twin ? `${label} [${row.slug}]` : label;
}

async function agreements(db: Db): Promise<Named[]> {
	const [rows, texts] = await Promise.all([
		db.select({ id: ndaTemplate.id, slug: ndaTemplate.slug }).from(ndaTemplate),
		db.select().from(ndaTemplateTranslation)
	]);
	const byTemplate = groupByKey(texts, (text) => text.templateId);
	return rows.map((row) => ({
		...row,
		names: Object.fromEntries(
			(byTemplate.get(row.id) ?? []).map((text) => [text.locale, text.name])
		)
	}));
}

const agreementLabel =
	(every: readonly Named[], id: string | null): Label =>
	(locale) => {
		const row = every.find((entry) => entry.id === id);
		return row ? calledAmong(every, row, locale) : m.pending_agreement_none({}, { locale });
	};

/** Null for an id that names none. */
export async function agreementWords(db: Db, id: string | null): Promise<Label | null> {
	const every = await agreements(db);
	if (id !== null && !every.some((row) => row.id === id)) return null;
	return agreementLabel(every, id);
}

export async function groupWords(db: Db, ids: readonly string[]): Promise<GroupWords[]> {
	if (ids.length === 0) return [];
	const [groups, templates] = await Promise.all([listGroups(db), agreements(db)]);
	return groups
		.filter((group) => ids.includes(group.id))
		.map((group) => {
			const labelAs: GroupWords['labelAs'] = (names, language) =>
				calledAmong(groups, { ...group, names }, language);
			return {
				id: group.id,
				updatedAt: group.updatedAt,
				label: (locale) => labelAs(group.names, locale),
				labelAs,
				agreement: agreementLabel(templates, group.ndaTemplateId)
			};
		});
}

export const withAgreement = (change: string, group: GroupWords, locale: Locale) =>
	m.pending_access_group_with_agreement({ change, agreement: group.agreement(locale) }, { locale });

export const groupList = (groups: readonly GroupWords[], locale: Locale) =>
	groups
		.map((group) =>
			m.pending_group_agreement(
				{ group: group.label(locale), agreement: group.agreement(locale) },
				{ locale }
			)
		)
		.sort((a, b) => a.localeCompare(b, locale))
		.join(', ') || m.pending_groups_none({}, { locale });

/**
 * Before a document's row: whatever changes a group locks it first and its documents after. Shared,
 * so that neither the name nor the agreement a person confirmed can change under the save.
 */
export async function lockGroupsRead(
	db: Db,
	expected: readonly { id: string; updatedAt: string }[] | undefined
): Promise<void> {
	if (!expected?.length) return;
	const rows = await db
		.select({ id: accessGroup.id, updatedAt: accessGroup.updatedAt })
		.from(accessGroup)
		.where(
			inArray(
				accessGroup.id,
				expected.map((group) => group.id)
			)
		)
		.orderBy(asc(accessGroup.id))
		.for('share');
	requireVersions(expected, rows, 'expectedGroups');
}
