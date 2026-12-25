import { parentPort } from 'node:worker_threads';
import { stampPdf, type StampInput } from '../delivery/watermark.ts';
import { drawAgreement, type AgreementDrawing } from './agreement.ts';
import { PdfInflationRefused } from './inflation.ts';

export type PdfJob = ({ kind: 'stamp' } & StampInput) | ({ kind: 'draw' } & AgreementDrawing);

export type PdfReply =
	| { ok: true; bytes: Uint8Array<ArrayBuffer>; pages: number }
	| { ok: false; refused: boolean; message: string };

async function run(job: PdfJob): Promise<PdfReply> {
	try {
		const done = job.kind === 'stamp' ? await stampPdf(job) : await drawAgreement(job);
		return { ok: true, ...done, bytes: done.bytes as Uint8Array<ArrayBuffer> };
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
	parentPort!.postMessage(reply, reply.ok ? [reply.bytes.buffer] : []);
});
