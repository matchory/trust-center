import { readFileSync } from 'node:fs';

type Env = Record<string, string | undefined>;

const SUFFIX = '_FILE';

/** Refuses `NAME` with `NAME_FILE`, and skips unknown names such as `SSL_CERT_FILE`. */
export function resolveFileVariables(
	env: Env,
	names: readonly string[],
	read: (path: string) => string = (path) => readFileSync(path, 'utf8')
): Env {
	const resolved: Env = { ...env };

	for (const name of names) {
		const key = `${name}${SUFFIX}`;
		const path = env[key];
		if (!path) continue;

		if (env[name]) throw new Error(`Set ${name} or ${key}, not both`);

		try {
			resolved[name] = read(path).replace(/\r?\n$/, '');
		} catch (cause) {
			const code = (cause as { code?: unknown }).code;
			throw new Error(
				`${key}: cannot read ${path}${typeof code === 'string' ? ` (${code})` : ''}`,
				{ cause }
			);
		}
		delete resolved[key];
	}

	return resolved;
}
