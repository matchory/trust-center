import { readFileSync } from 'node:fs';

type Env = Record<string, string | undefined>;

const SUFFIX = '_FILE';

/**
 * Reads `NAME_FILE` into `NAME` for each setting in `names`, the convention Docker and
 * Swarm secrets are mounted for: a secret lands as a file under `/run/secrets`,
 * and the image is distroless, so there is no shell to export it from. The
 * environment then never holds the value, and `docker inspect` cannot show it.
 *
 * Setting both is refused rather than ranked: two sources for one secret is a
 * deployment that has drifted, and picking either silently hides which one is
 * live. One trailing newline is dropped, because `echo value > file` writes one
 * and no setting here ends in one. An unreadable file names its path and the
 * system code, never the contents.
 *
 * Only names the configuration knows: a base image can set `SSL_CERT_FILE` or
 * the like, and a variable this app never reads must not be able to stop it
 * from booting.
 */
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
