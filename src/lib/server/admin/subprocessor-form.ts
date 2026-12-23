import { domainFromInput } from '../../domain';
import { parseDomain } from '../domain';
import { versionAfter, type SaveStep } from '../ops/adapters/form';
import { setSubprocessorLogoOp } from '../ops/content/subprocessors';

/** What is still no hostname goes to the operation as typed, which refuses it on `domain`. */
export function consoleDomain(value: FormDataEntryValue | null): string | null {
	const typed = domainFromInput(String(value ?? ''));
	return typed ? (parseDomain(typed) ?? typed) : null;
}

/** Without an `id`, for the subprocessor that the step before created. */
export async function logoStep(form: FormData, id?: string): Promise<SaveStep | null> {
	const file = form.get('logo');
	const bytes =
		file instanceof File && file.size > 0 ? new Uint8Array(await file.arrayBuffer()) : null;
	const changes = form.getAll('logoChange').map(String);
	if (!bytes && !changes.includes('remove')) return null;
	return {
		op: setSubprocessorLogoOp,
		input: (previous) => ({
			id: id ?? (previous as { id: string }).id,
			expectedUpdatedAt: versionAfter(previous, form),
			logo: bytes
				? {
						contentBase64: Buffer.from(bytes).toString('base64'),
						source: changes.some((change) => change.startsWith('fetched:')) ? 'fetched' : 'uploaded'
					}
				: null
		})
	};
}
