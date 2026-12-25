import {
	createControlGroup,
	setControlGroupTranslation
} from '../../src/lib/server/content/controls';
import type { Db } from '../../src/lib/server/db';

/** Named in German, the suites' default locale: only such a group takes a published control. */
export async function namedControlGroup(db: Db, slug: string, name = 'Zugang'): Promise<string> {
	const id = await createControlGroup(db, { slug });
	await setControlGroupTranslation(db, id, 'de', { name, description: null });
	return id;
}
