import type { Db } from '../db';
import { answerCategories } from './categories';

export interface AdminAnswerCategory {
	id: string;
	slug: string;
	position: number;
	names: Record<string, string>;
	updatedAt: Date;
}

export async function listAnswerCategories(db: Db): Promise<AdminAnswerCategory[]> {
	return (await answerCategories.list(db)).map(({ id, slug, position, names, updatedAt }) => ({
		id,
		slug,
		position,
		names,
		updatedAt
	}));
}
