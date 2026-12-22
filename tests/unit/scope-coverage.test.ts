import { expect, it } from 'vitest';
import { m } from '../../src/lib/paraglide/messages.js';
import { listOperations } from '../../src/lib/server/ops';
import { scopeCoverage } from '../../src/routes/(admin)/admin/api-clients/coverage';

it('a scope is said to delete only the types that have a delete', () => {
	const { summary } = scopeCoverage()['content:write'];
	const named = (sentence: string) =>
		sentence
			.replace(/^[^:]*: /, '')
			.replace(/\.$/, '')
			.split(', ');
	const [deletes, edits] = summary.split(/(?<=\.) /).map(named);

	const deletable = listOperations().filter(({ name }) => name.endsWith('.delete'));
	expect(deletes).toHaveLength(deletable.length);
	expect(deletes).toContain(m.nav_documents());
	expect(deletes).not.toContain(m.nav_agreements());
	expect(edits).toEqual([m.nav_agreements()]);
});
