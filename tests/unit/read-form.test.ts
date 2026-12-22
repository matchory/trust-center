import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readForm } from '../../src/lib/server/http/read-form';

const posted = (form: FormData) =>
	new Request('https://trust.example.com/', { method: 'POST', body: form });

describe('readForm', () => {
	it('counts a line break as the browser does, whichever way it was sent', async () => {
		const form = new FormData();
		form.set('text', 'a\r\nb\rc\nd\r\n\r\ne');
		expect((await readForm(posted(form))).get('text')).toBe('a\nb\nc\nd\n\ne');
	});

	it('keeps repeated fields in order and a file byte for byte', async () => {
		const form = new FormData();
		form.append('id', 'one');
		form.append('id', 'two');
		form.set('file', new File(['x\r\ny'], 'a.txt', { type: 'text/plain' }));
		const read = await readForm(posted(form));
		expect(read.getAll('id')).toEqual(['one', 'two']);
		const file = read.get('file') as File;
		expect([file.name, file.type, await file.text()]).toEqual(['a.txt', 'text/plain', 'x\r\ny']);
	});

	// A form read directly would refuse, or store, a text the page allowed.
	it('is how every console page, and the public request form, reads its form', () => {
		const files = readdirSync('src/routes/(admin)', { recursive: true, encoding: 'utf8' })
			.filter((file) => file.endsWith('.ts'))
			.map((file) => join('src/routes/(admin)', file))
			.concat(
				'src/lib/server/ops/adapters/form.ts',
				'src/lib/server/admin/actions.ts',
				'src/routes/(portal)/request/+page.server.ts'
			);
		expect(files.filter((file) => readFileSync(file, 'utf8').includes('.formData()'))).toEqual([]);
	});
});
