const TIMEOUT_MS = 60_000;
const FIRST_DELAY_MS = 500;
const MAX_DELAY_MS = 5_000;

/**
 * What a database that is not reachable *yet* answers: nothing listening, a
 * name that does not resolve yet, a route that is not up yet, or Postgres
 * itself still starting (57P03). A container's network can come up after the
 * process does — on a tailnet every restart is a new node, and its DNS and
 * routes arrive a few seconds late — and Compose starts the app beside a
 * Postgres that is still initialising.
 *
 * Everything else is an answer, and waiting would only delay the same
 * failure: a wrong password (28P01) or a missing database (3D000) fails at once.
 */
const NOT_YET = new Set([
	'ECONNREFUSED',
	'ECONNRESET',
	'ENOTFOUND',
	'EAI_AGAIN',
	'EHOSTUNREACH',
	'ENETUNREACH',
	'ETIMEDOUT',
	'CONNECT_TIMEOUT',
	'57P03'
]);

export interface WaitOptions {
	timeoutMs?: number;
	/** Injected in tests only. */
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
	log?: (line: string) => void;
}

/**
 * Runs `probe` until it succeeds, retrying only while the database is not
 * reachable yet, for up to a minute. Before this the first failure exited the
 * process, and the orchestrator's restart started the same race again — on a
 * tailnet as a new node each time.
 *
 * Logs and errors carry the code alone (`ECONNREFUSED`, `28P01`): a driver's
 * message can quote the connection string.
 */
export async function waitForDatabase(
	probe: () => Promise<unknown>,
	options: WaitOptions = {}
): Promise<void> {
	const now = options.now ?? Date.now;
	const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	const log = options.log ?? ((line) => console.warn(line));
	const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
	const deadline = now() + timeoutMs;

	for (let delay = FIRST_DELAY_MS; ; delay = Math.min(delay * 2, MAX_DELAY_MS)) {
		try {
			await probe();
			return;
		} catch (cause) {
			const code = errorCode(cause);
			if (!code || !NOT_YET.has(code)) {
				throw new Error(`Database check failed: ${code ?? 'unknown error'}`, { cause });
			}
			if (now() + delay > deadline) {
				throw new Error(`Database not reachable after ${timeoutMs / 1000}s: ${code}`, { cause });
			}

			log(
				JSON.stringify({
					level: 'warn',
					scope: 'startup',
					message: `database not reachable yet (${code}), retrying`
				})
			);
			await sleep(delay);
		}
	}
}

/** Drizzle wraps the driver's error, so the code is one or more `cause`s down. */
function errorCode(error: unknown): string | undefined {
	let current = error;
	for (let depth = 0; current instanceof Error && depth < 4; depth++) {
		const code = (current as { code?: unknown }).code;
		if (typeof code === 'string') return code;
		current = current.cause;
	}
	return undefined;
}
