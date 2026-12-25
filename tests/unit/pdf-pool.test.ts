import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { PdfInflationRefused } from '../../src/lib/server/pdf/inflation';
import { createPdfPool, PdfWorkerFailed, type PdfPool } from '../../src/lib/server/pdf/pool';
import { objectStreamPdf } from '../helpers/bombs';
import { blankPdf, drawnText } from '../helpers/pdf';
import type { PdfJob } from '../../src/lib/server/pdf/worker';

/** Does what the job's title says, and answers with the thread it ran on and the jobs it has seen. */
const SCRIPTED = `
	const { parentPort, threadId } = require('node:worker_threads');
	let seen = 0;
	parentPort.on('message', ({ documentTitle }) => {
		seen += 1;
		if (documentTitle === 'hang') for (;;);
		if (documentTitle === 'crash') throw new Error('out of ideas');
		if (documentTitle === 'exit') process.exit(3);
		const answer = () =>
			parentPort.postMessage({ ok: true, result: { bytes: Uint8Array.of(seen), pages: threadId } });
		if (documentTitle === 'slow') setTimeout(answer, 100);
		else answer();
	});
`;

const job = (documentTitle: string): PdfJob<'draw'> => ({
	kind: 'draw',
	fontDir: '',
	documentTitle,
	bodyMd: '',
	layout: { title: '' }
});

const pools: PdfPool[] = [];
let started = 0;

function scripted(options: { size?: number; jobMs?: number; idleMs?: number } = {}): PdfPool {
	started = 0;
	const pool = createPdfPool({
		size: 1,
		jobMs: 60_000,
		idleMs: 60_000,
		...options,
		start: () => {
			started += 1;
			return new Worker(SCRIPTED, { eval: true });
		}
	});
	pools.push(pool);
	return pool;
}

afterEach(async () => {
	for (const pool of pools.splice(0)) await pool.close();
});

describe('a PDF worker that fails', () => {
	it.each([
		['takes too long', 'hang', 'took over 5000 ms', 5000],
		['throws', 'crash', 'crashed', 60_000],
		['ends', 'exit', 'ended', 60_000]
	])(
		'fails only its own job when it %s, and the next one runs',
		async (_, title, message, jobMs) => {
			const pool = scripted({ jobMs });

			const failed = pool.run(job(title));
			const waiting = pool.run(job('answer'));

			await expect(failed).rejects.toThrow(message);
			await expect(failed).rejects.toBeInstanceOf(PdfWorkerFailed);
			expect((await waiting).bytes).toEqual(Uint8Array.of(1));
			expect(started).toBe(2);
		}
	);

	it('fails the job when no worker can be started', async () => {
		const pool = createPdfPool({
			size: 1,
			jobMs: 60_000,
			idleMs: 60_000,
			start: () => {
				throw new Error('no threads left');
			}
		});
		await expect(pool.run(job('answer'))).rejects.toThrow('no threads left');
	});
});

describe('the PDF queue', () => {
	it('starts no worker before the first job, and never more than its size', async () => {
		const pool = scripted({ size: 2 });
		expect(started).toBe(0);

		const results = await Promise.all(Array.from({ length: 6 }, () => pool.run(job('slow'))));

		expect(started).toBe(2);
		expect(new Set(results.map((result) => result.pages)).size).toBe(2);
		expect(results[0]!.queuedMs).toBeLessThan(results[5]!.queuedMs);
	});

	it('takes urgent jobs, in their order, before the ones already waiting', async () => {
		const pool = scripted();
		const finished: string[] = [];
		const run = (name: string, urgent = false) =>
			pool.run(job('slow'), { urgent }).then(() => finished.push(name));

		await Promise.all([run('running'), run('waiting'), run('first', true), run('second', true)]);

		expect(finished).toEqual(['running', 'first', 'second', 'waiting']);
	});

	it('ends an idle worker and starts another when there is work again', async () => {
		const pool = scripted({ idleMs: 1 });
		await pool.run(job('answer'));
		await expect.poll(async () => (await pool.run(job('slow'))) && started).toBeGreaterThan(1);
	});

	it('fails what is running and waiting when the server stops, and takes nothing more', async () => {
		const pool = scripted();
		const outcomes = Promise.allSettled([pool.run(job('hang')), pool.run(job('answer'))]);

		await pool.close();

		expect((await outcomes).map((outcome) => outcome.status)).toEqual(['rejected', 'rejected']);
		await expect(pool.run(job('answer'))).rejects.toThrow('stopping');
		expect(started).toBe(1);
	});
});

describe('the real PDF worker', () => {
	const stamp = async (source: Uint8Array): Promise<PdfJob<'stamp'>> => ({
		kind: 'stamp',
		source,
		fontDir: './assets/fonts',
		recipient: {
			name: 'A Person',
			company: 'Acme GmbH',
			email: 'a.person@acme.example',
			at: new Date('2026-08-29T10:00:00Z'),
			notice: 'Confidential'
		},
		deliveryId: '0123456789abcdef0123456789abcdef',
		maxInflatedBytes: 64 * 1024 * 1024
	});

	function real(): PdfPool {
		const pool = createPdfPool({ size: 1, jobMs: 60_000, idleMs: 60_000 });
		pools.push(pool);
		return pool;
	}

	it('stamps the file and takes its bytes instead of copying them', async () => {
		const source = new Uint8Array(await blankPdf(3));
		const { bytes, pages } = await real().run(await stamp(source), { transfer: [source.buffer] });

		expect(pages).toBe(3);
		expect(await drawnText(bytes)).toContain('a.person@acme.example');
		expect(source.byteLength).toBe(0);
	});

	it('refuses a file past the bound as the same error a direct call throws', async () => {
		const pool = real();
		await expect(
			pool.run(await stamp(new Uint8Array(await objectStreamPdf(128))))
		).rejects.toBeInstanceOf(PdfInflationRefused);
		expect((await pool.run(await stamp(await blankPdf(1)))).pages).toBe(1);
	});

	it('does not keep the process running once it is idle', async () => {
		const script = `
			const { createPdfPool } = await import(${JSON.stringify(resolve('src/lib/server/pdf/pool.ts'))});
			const pool = createPdfPool({ size: 1, jobMs: 600_000, idleMs: 600_000 });
			const { pages } = await pool.run({
				kind: 'draw', fontDir: './assets/fonts', documentTitle: 't', bodyMd: 'text', layout: { title: 't' }
			});
			console.log('pages', pages);
		`;
		const { stdout } = await promisify(execFile)(
			process.execPath,
			['--input-type=module', '-e', script],
			{ timeout: 25_000 }
		);
		expect(stdout.trim()).toBe('pages 1');
	});
});
