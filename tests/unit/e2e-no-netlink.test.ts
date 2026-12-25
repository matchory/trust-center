import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WITHOUT_NETLINK } from '../setup/e2e-network';

const node = async (source: string) => {
	const [command, ...args] = [...WITHOUT_NETLINK, process.execPath, '-e', source];
	return (await promisify(execFile)(command!, args)).stdout.trim();
};

describe.runIf(process.platform === 'linux')('the network an e2e run sees', () => {
	const server = createServer((_, response) => response.end('served'));
	let url: string;
	beforeAll(async () => {
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		url = `http://localhost:${(server.address() as AddressInfo).port}`;
	});
	afterAll(() => server.close());

	it('says nothing of the interfaces that come and go', async () => {
		const read = `try { os.networkInterfaces(); console.log('read') } catch { console.log('refused') }`;
		expect(await node(read)).toBe('refused');
	});

	it('still reaches a server by name', async () => {
		expect(await node(`fetch('${url}').then((r) => r.text()).then(console.log)`)).toBe('served');
	});
});
