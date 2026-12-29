import type { Db } from '../../db';
import { documentTranslation } from '../../db/schema';
import { nameFor, namesByRow, quoted, type Label } from './shared';

/** A document as a pending sentence speaks of it. */
export interface DocumentWords {
	titles: Record<string, string>;
	label: Label;
}

export const documentLabel =
	(titles: Record<string, string>, slug: string): Label =>
	(locale) => {
		const title = quoted(nameFor(titles, locale), '');
		return title ? `${title} [${slug}]` : slug;
	};

export async function documentWords(
	db: Db,
	rows: readonly { id: string; slug: string }[]
): Promise<Map<string, DocumentWords>> {
	if (rows.length === 0) return new Map();
	const titles = await namesByRow(
		db,
		documentTranslation.documentId,
		documentTranslation.title,
		rows.map((row) => row.id)
	);
	return new Map(
		rows.map(({ id, slug }) => {
			const own = titles.get(id) ?? {};
			return [id, { titles: own, label: documentLabel(own, slug) }];
		})
	);
}

export const documentLabels = async (
	db: Db,
	rows: readonly { id: string; slug: string }[]
): Promise<Map<string, Label>> =>
	new Map([...(await documentWords(db, rows))].map(([id, { label }]) => [id, label]));
