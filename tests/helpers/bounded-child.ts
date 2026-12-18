import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * What a parser did with one file, observed from outside the process it ran in.
 * `result` is absent when the child never got to say: killed for its heap, or
 * for the time limit.
 */
export interface BoundedRun {
	result?: { outcome: 'accepted' | 'refused'; name?: string; detail: string };
	exitCode: number | null;
	signal: NodeJS.Signals | null;
	timedOut: boolean;
	ms: number;
	stderrTail: string;
}

/** Old-space cap of the child, in MB: well under the container a deployment runs in. */
export const CHILD_HEAP_MB = 512;

const ENTRY = fileURLToPath(new URL('./bounded-parse.ts', import.meta.url));

/**
 * Runs one upload parser over `bytes` in a child Node process with a capped
 * heap and a wall-clock limit, so an input that makes the parser grow without
 * bound kills the child, never the test runner or the machine it shares.
 */
export async function boundedParse(
	kind: 'xlsx' | 'pdf',
	bytes: Uint8Array,
	opts: { timeoutMs: number }
): Promise<BoundedRun> {
	const dir = await mkdtemp(join(tmpdir(), 'bounded-parse-'));
	const path = join(dir, `input.${kind}`);
	await writeFile(path, bytes);

	try {
		return await new Promise<BoundedRun>((resolve) => {
			const started = Date.now();
			const child = spawn(
				process.execPath,
				[`--max-old-space-size=${CHILD_HEAP_MB}`, ENTRY, kind, path],
				{ stdio: ['ignore', 'pipe', 'pipe'] }
			);
			let stdout = '';
			let stderr = '';
			let timedOut = false;
			child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
			child.stderr.on(
				'data',
				(chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-8000))
			);
			const timer = setTimeout(() => {
				timedOut = true;
				child.kill('SIGKILL');
			}, opts.timeoutMs);

			child.on('close', (exitCode, signal) => {
				clearTimeout(timer);
				const line = stdout.trim().split('\n').pop();
				let result: BoundedRun['result'];
				try {
					result = line ? JSON.parse(line) : undefined;
				} catch {
					result = undefined;
				}
				resolve({
					result,
					exitCode,
					signal,
					timedOut,
					ms: Date.now() - started,
					// V8's native stack frames (`12: 0x…`) say nothing a reader can use;
					// the line above them names why the child died.
					stderrTail: stderr
						.trim()
						.split('\n')
						.filter((line) => !/^\s*\d+: 0x/.test(line))
						.slice(-6)
						.join('\n')
				});
			});
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
