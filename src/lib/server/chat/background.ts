import { unknownFault } from '../fault';

/** For work the chat service must not wait for: it gives up on an answer within seconds. */
export function inBackground(work: () => Promise<unknown>): void {
	void work().catch((cause: unknown) => {
		console.error(JSON.stringify({ level: 'error', scope: 'chat', ...unknownFault(cause) }));
	});
}
