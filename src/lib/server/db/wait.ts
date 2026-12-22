const TIMEOUT_MS = 60_000;
const FIRST_DELAY_MS = 500;
const MAX_DELAY_MS = 5_000;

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
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
	log?: (line: string) => void;
}

/** Logs and errors carry the code alone: a driver's message can quote the connection string. */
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

function errorCode(error: unknown): string | undefined {
	let current = error;
	for (let depth = 0; current instanceof Error && depth < 4; depth++) {
		const code = (current as { code?: unknown }).code;
		if (typeof code === 'string') return code;
		current = current.cause;
	}
	return undefined;
}
