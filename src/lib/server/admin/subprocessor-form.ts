import { domainFromInput } from '../../domain';
import { parseDomain } from '../domain';
import type { SaveStep } from '../ops/adapters/form';
import { setSubprocessorLogoOp } from '../ops/content/subprocessors';

/**
 * The domain as the console takes it, for the editor and the create page
 * alike: a pasted address reduced to its host, an international name in its
 * ASCII form. What is still no hostname goes to the operation as typed, which
 * refuses it on `domain`; an empty field is no domain.
 */
export function consoleDomain(value: FormDataEntryValue | null): string | null {
	const typed = domainFromInput(String(value ?? ''));
	return typed ? (parseDomain(typed) ?? typed) : null;
}

/**
 * The logo's step of a console save, or null when the form changes no logo:
 * the file the logo field staged (chosen, or fetched by the console's lookup,
 * which `logoSource` says), or its removal. The bytes travel as
 * `subprocessors.set_logo` takes them, so the console's logo is checked and
 * recorded exactly as an agent's is.
 */
export async function logoStep(
	form: FormData,
	id: string | ((previous: unknown) => string),
	version: (previous: unknown) => unknown
): Promise<SaveStep | null> {
	const file = form.get('logo');
	const bytes =
		file instanceof File && file.size > 0 ? new Uint8Array(await file.arrayBuffer()) : null;
	if (!bytes && !form.getAll('logoChange').includes('remove')) return null;
	return {
		op: setSubprocessorLogoOp,
		input: (previous) => ({
			id: typeof id === 'function' ? id(previous) : id,
			expectedUpdatedAt: version(previous),
			logo: bytes
				? {
						contentBase64: Buffer.from(bytes).toString('base64'),
						source: form.get('logoSource') === 'fetched' ? 'fetched' : 'uploaded'
					}
				: null
		})
	};
}
