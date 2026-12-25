import { createHash } from 'node:crypto';

/** For a record without an `updated_at`: the same values give the same version. */
export function valueVersion(values: readonly unknown[]): string {
	return createHash('sha256').update(JSON.stringify(values)).digest('base64url');
}
