import { parentPort } from 'node:worker_threads';
import { stampPdf, type StampInput } from '../delivery/watermark.ts';
import { drawAgreement, type AgreementDrawing } from './agreement.ts';
import { checkPdf, type PdfCheck, type PdfCheckInput } from './check.ts';
import { PdfInflationRefused } from './inflation.ts';

interface PdfFile {
	bytes: Uint8Array<ArrayBuffer>;
	pages: number;
}

interface PdfKinds {
	stamp: { input: StampInput; result: PdfFile };
	draw: { input: AgreementDrawing; result: PdfFile };
	check: { input: PdfCheckInput; result: PdfCheck };
}

export type PdfKind = keyof PdfKinds;
export type PdfJob<K extends PdfKind = PdfKind> = {
	[Kind in K]: { kind: Kind } & PdfKinds[Kind]['input'];
}[K];
export type PdfResult<K extends PdfKind = PdfKind> = PdfKinds[K]['result'];

export type PdfReply =
	{ ok: true; result: PdfResult } | { ok: false; refused: boolean; message: string };

async function resultOf(job: PdfJob): Promise<PdfResult> {
	if (job.kind === 'check') return checkPdf(job);
	const { bytes, pages } = job.kind === 'stamp' ? await stampPdf(job) : await drawAgreement(job);
	return { bytes: bytes as Uint8Array<ArrayBuffer>, pages };
}

async function run(job: PdfJob): Promise<PdfReply> {
	try {
		return { ok: true, result: await resultOf(job) };
	} catch (cause) {
		return {
			ok: false,
			refused: cause instanceof PdfInflationRefused,
			message: cause instanceof Error ? cause.message : String(cause)
		};
	}
}

parentPort!.on('message', async (job: PdfJob) => {
	const reply = await run(job);
	parentPort!.postMessage(
		reply,
		reply.ok && 'bytes' in reply.result ? [reply.result.bytes.buffer] : []
	);
});
