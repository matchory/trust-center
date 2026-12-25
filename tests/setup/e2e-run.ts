import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { SERIAL_LANES, unassigned } from './e2e-lanes.ts';
import { withoutNetlink } from './e2e-network.ts';

const PLAYWRIGHT = 'node_modules/@playwright/test/cli.js';
const BUILD_INPUTS = [
	'src',
	'tools/activity-ids.js',
	'static',
	'messages',
	'project.inlang',
	'package.json',
	'pnpm-lock.yaml',
	'vite.config.ts',
	'tsconfig.json'
];
const STAMP = 'build/.inputs';

/** Tracked and untracked files, not ignored ones: what a build reads, by content. */
function inputsHash(): string {
	const files = execFileSync(
		'git',
		['ls-files', '-co', '--exclude-standard', '-z', '--', ...BUILD_INPUTS],
		{ maxBuffer: 64 * 1024 * 1024 }
	)
		.toString()
		.split('\0')
		.filter((file) => file !== '' && existsSync(file))
		.sort();
	const hash = createHash('sha256');
	for (const file of files) hash.update(file).update('\0').update(readFileSync(file));
	return hash.digest('hex');
}

const running = new Set<ChildProcess>();
let interrupted = false;

// Playwright stops its servers and drops its database on SIGINT only, and quits at once on a second
// one. So each run is a group of its own, out of the terminal's reach, and gets one per signal here.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
	process.on(signal, () => {
		interrupted = true;
		for (const child of running) {
			try {
				process.kill(-child.pid!, 'SIGINT');
			} catch {
				// Gone already.
			}
		}
	});
}

function run(command: string[], env: NodeJS.ProcessEnv = {}, quiet = false) {
	return new Promise<{ code: number; output: string }>((resolve) => {
		const child = spawn(command[0]!, command.slice(1), {
			detached: true,
			env: { ...process.env, ...env },
			stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit'
		});
		running.add(child);
		let output = '';
		child.stdout?.on('data', (chunk) => (output += chunk));
		child.stderr?.on('data', (chunk) => (output += chunk));
		child.on('close', (code) => {
			running.delete(child);
			resolve({ code: interrupted ? 130 : (code ?? 1), output });
		});
	});
}

async function build(): Promise<void> {
	if (process.env.CI) return;
	const hash = inputsHash();
	if (existsSync('build/index.js') && existsSync(STAMP) && readFileSync(STAMP, 'utf8') === hash) {
		console.log('e2e: the build is current, not rebuilding');
		return;
	}
	const { code } = await run(['pnpm', 'build']);
	if (code !== 0) process.exit(code);
	writeFileSync(STAMP, hash);
}

const args = process.argv.slice(2);
await build();
const built = { E2E_BUILT: '1' };
const playwright = [...withoutNetlink(), 'node', PLAYWRIGHT, 'test'];

// Anything named on the command line, or an on-demand capture, is one run as Playwright has it.
if (args.length > 0 || process.env.SHOTS || process.env.STATES_URL) {
	const { code } = await run([...playwright, ...args], built);
	process.exit(code);
}

const stray = unassigned(
	readdirSync('tests/e2e').filter((file) => file.endsWith('.serial.spec.ts'))
);
if (stray.length > 0) {
	console.error(`e2e: not in exactly one lane of tests/setup/e2e-lanes.ts: ${stray.join(', ')}`);
	process.exit(1);
}

const lanes = Object.keys(SERIAL_LANES);
const cores = availableParallelism();
// A browser is a core, and twelve of them on twelve cores time out as they start: four lanes at a
// time beside the workers, two cores left over. A small machine runs two lanes beside two workers.
const laneSlots = cores >= 8 ? Math.min(4, lanes.length) : 2;
const workers = Math.max(2, cores - laneSlots - (cores >= 8 ? 2 : 0));
const started = Date.now();

const queue = [...lanes];
const results: { lane: string; code: number; output: string }[] = [];
const serial = Promise.all(
	Array.from({ length: laneSlots }, async () => {
		for (let lane = queue.shift(); lane && !interrupted; lane = queue.shift()) {
			results.push({
				lane,
				...(await run(
					[...playwright, '--project=serial', '--workers=1'],
					{ ...built, E2E_LANE: lane },
					true
				))
			});
		}
	})
);
const main = run(
	[
		...playwright,
		'--project=app',
		'--project=origin',
		'--project=api-only',
		'--project=mcp-only',
		'--no-deps',
		`--workers=${workers}`
	],
	{ ...built, E2E_LANE: 'app' }
);

let failed = (await main).code !== 0;
await serial;
if (interrupted) process.exit(130);
for (const { lane, code, output } of results) {
	console.log(`\n── serial lane ${lane} ${'─'.repeat(60)}`);
	// A lane that passed is its last lines; one that failed is all of it.
	console.log(code === 0 ? output.trimEnd().split('\n').slice(-3).join('\n') : output);
	failed ||= code !== 0;
}
console.log(
	`\ne2e: ${failed ? 'failed' : 'passed'} in ${Math.round((Date.now() - started) / 1000)}s`
);
process.exit(failed ? 1 : 0);
