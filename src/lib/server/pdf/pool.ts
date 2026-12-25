import { Worker } from 'node:worker_threads';
import { onShutdown } from '../shutdown.ts';
import { PdfInflationRefused } from './inflation.ts';
import type { PdfJob, PdfReply } from './worker.ts';

export class PdfWorkerFailed extends Error {
	override name = 'PdfWorkerFailed';
}

export interface PdfResult {
	bytes: Uint8Array<ArrayBuffer>;
	pages: number;
	queuedMs: number;
}

export interface PdfPool {
	/** Takes `transfer` away from the caller. Urgent jobs go ahead of the others that wait. */
	run(job: PdfJob, options?: { transfer?: ArrayBuffer[]; urgent?: boolean }): Promise<PdfResult>;
	close(): Promise<void>;
}

interface Task {
	job: PdfJob;
	transfer: ArrayBuffer[];
	urgent: boolean;
	queuedAt: number;
	startedAt: number;
	resolve(result: PdfResult): void;
	reject(cause: unknown): void;
}

interface Member {
	worker: Worker;
	task: Task | null;
	/** Ends a job that takes too long, or a worker with nothing to do. */
	timer?: ReturnType<typeof setTimeout>;
}

const startWorker = () =>
	// No environment: the thread that reads an uploaded file is given none of the secrets.
	new Worker(new URL('./worker.ts', import.meta.url), { env: {}, execArgv: [] });

export function createPdfPool(options: {
	size: number;
	jobMs: number;
	idleMs: number;
	start?: () => Worker;
}): PdfPool {
	const start = options.start ?? startWorker;
	const members = new Set<Member>();
	const waiting: Task[] = [];
	let closed = false;

	function remove(member: Member, cause: Error): void {
		if (!members.delete(member)) return;
		clearTimeout(member.timer);
		void member.worker.terminate();
		member.task?.reject(cause);
		dispatch();
	}

	function add(): Member {
		const member: Member = { worker: start(), task: null };
		member.worker.on('message', (reply: PdfReply) => finish(member, reply));
		member.worker.on('messageerror', (cause) => remove(member, cause));
		member.worker.on('error', (cause) =>
			remove(member, new PdfWorkerFailed('The PDF worker crashed.', { cause }))
		);
		member.worker.on('exit', () => remove(member, new PdfWorkerFailed('The PDF worker ended.')));
		members.add(member);
		return member;
	}

	function finish(member: Member, reply: PdfReply): void {
		const task = member.task;
		if (!task) return;
		clearTimeout(member.timer);
		member.task = null;
		member.worker.unref();
		member.timer = setTimeout(
			() => remove(member, new PdfWorkerFailed('The PDF worker was idle.')),
			options.idleMs
		);
		member.timer.unref();

		if (reply.ok) {
			const { bytes, pages } = reply;
			task.resolve({ bytes, pages, queuedMs: task.startedAt - task.queuedAt });
		} else if (reply.refused) task.reject(new PdfInflationRefused(reply.message));
		else task.reject(new Error(reply.message));
		dispatch();
	}

	function assign(member: Member, task: Task): void {
		clearTimeout(member.timer);
		member.task = task;
		task.startedAt = performance.now();
		member.worker.ref();
		member.timer = setTimeout(
			() => remove(member, new PdfWorkerFailed(`The PDF took over ${options.jobMs} ms.`)),
			options.jobMs
		);
		member.worker.postMessage(task.job, task.transfer);
	}

	function dispatch(): void {
		while (waiting.length > 0) {
			let member = [...members].find((candidate) => !candidate.task);
			if (!member && members.size >= options.size) return;
			const task = waiting.shift()!;
			try {
				member ??= add();
				assign(member, task);
			} catch (cause) {
				task.reject(cause);
				if (member) {
					member.task = null;
					remove(member, new PdfWorkerFailed('The PDF worker took no job.'));
				}
			}
		}
	}

	return {
		run: (job, { transfer = [], urgent = false } = {}) =>
			new Promise((resolve, reject) => {
				if (closed) return reject(new PdfWorkerFailed('The server is stopping.'));
				const task = {
					job,
					transfer,
					urgent,
					queuedAt: performance.now(),
					startedAt: 0,
					resolve,
					reject
				};
				const behind = urgent ? waiting.findIndex((other) => !other.urgent) : -1;
				waiting.splice(behind === -1 ? waiting.length : behind, 0, task);
				dispatch();
			}),
		async close() {
			closed = true;
			const stopping = new PdfWorkerFailed('The server is stopping.');
			for (const task of waiting.splice(0)) task.reject(stopping);
			const ended = [...members].map((member) => member.worker.terminate());
			for (const member of members) remove(member, stopping);
			await Promise.all(ended);
		}
	};
}

/** Not one per core: a large file takes a worker several hundred megabytes. */
const WORKERS = 2;
const JOB_MS = 60_000;
const IDLE_MS = 30_000;

let shared: PdfPool | undefined;

export const runPdfJob: PdfPool['run'] = (job, options) => {
	if (!shared) {
		shared = createPdfPool({ size: WORKERS, jobMs: JOB_MS, idleMs: IDLE_MS });
		onShutdown('pdf workers', shared.close);
	}
	return shared.run(job, options);
};
