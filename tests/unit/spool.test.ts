import { spawn } from 'node:child_process';
import type { FileHandle } from 'node:fs/promises';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { crc32 } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openSpool, SPOOL_MAX_BYTES, type SpooledFile } from '../../src/lib/server/delivery/spool';

const disk = vi.hoisted(() => ({
	opened: [] as { path: string; file: FileHandle }[],
	modes: [] as number[],
	fault: null as (() => void) | null
}));

vi.mock('node:fs/promises', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:fs/promises')>();
	return {
		...actual,
		open: async (...args: Parameters<typeof actual.open>) => {
			const file = await actual.open(...args);
			const write = file.write.bind(file) as (...args: unknown[]) => unknown;
			file.write = (async (...input: unknown[]) => {
				disk.fault?.();
				return write(...input);
			}) as typeof file.write;
			disk.opened.push({ path: String(args[0]), file });
			disk.modes.push((await actual.stat(dirname(String(args[0])))).mode & 0o777);
			disk.modes.push((await file.stat()).mode & 0o777);
			return file;
		}
	};
});

const before = process.env.TMPDIR;
let directory: string;
const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

beforeEach(async () => {
	if (before === undefined) delete process.env.TMPDIR;
	directory = await mkdtemp(join(tmpdir(), 'spool-test-'));
	process.env.TMPDIR = directory;
	disk.opened.length = 0;
	disk.modes.length = 0;
	logged.mockClear();
});

afterEach(async () => {
	if (before === undefined) delete process.env.TMPDIR;
	else process.env.TMPDIR = before;
	disk.fault = null;
	await rm(directory, { recursive: true, force: true });
	const everything = await openSpool(SPOOL_MAX_BYTES);
	expect(everything, 'a case left room reserved').not.toBeNull();
	await everything!.close();
});

async function contents(file: SpooledFile): Promise<Buffer> {
	const chunks: Uint8Array[] = [];
	for await (const chunk of await file.open()) chunks.push(chunk);
	return Buffer.concat(chunks);
}

const bytesOf = (length: number, seed: number) =>
	Uint8Array.from({ length }, (_, index) => (index * seed) % 251);

describe('openSpool', () => {
	it('gives every file back as it was, more than once and in any order', async () => {
		const spool = (await openSpool(1_000_000))!;
		const written = [bytesOf(200_000, 3), new Uint8Array(0), bytesOf(65_536, 7), bytesOf(1, 5)];
		const files = [];
		for (const bytes of written) files.push(await spool.add(bytes));
		spool.seal();

		expect(spool.inMemory).toBe(false);
		for (const index of [2, 0, 3, 1, 0]) {
			const expected = Buffer.from(written[index]!);
			expect(files[index]).toMatchObject({ size: expected.byteLength, crc32: crc32(expected) });
			expect((await contents(files[index]!)).equals(expected)).toBe(true);
		}
		await spool.close();
	});

	it('writes to a private file that has no name from before its first byte', async () => {
		const spool = (await openSpool(1000))!;
		expect(disk.opened).toHaveLength(1);
		expect(dirname(dirname(disk.opened[0]!.path))).toBe(directory);
		expect(disk.modes).toEqual([0o700, 0o600]);
		expect(await readdir(directory)).toEqual([]);

		await spool.add(bytesOf(1000, 3));
		expect(await readdir(directory)).toEqual([]);
		expect((await disk.opened[0]!.file.stat()).size).toBe(1000);
		await spool.close();
		expect(disk.opened[0]!.file.fd).toBe(-1);
	});

	it('admits one of two that start together when only one fits', async () => {
		const share = SPOOL_MAX_BYTES * 0.6;
		const spools = await Promise.all([openSpool(share), openSpool(share)]);
		expect(spools.map(Boolean)).toEqual([true, false]);
		await spools[0]!.close();
	});

	it('counts what is written once sealed, and nothing once closed', async () => {
		const first = (await openSpool(SPOOL_MAX_BYTES))!;
		await first.add(bytesOf(1000, 3));
		expect(await openSpool(1)).toBeNull();

		first.seal();
		expect(await openSpool(SPOOL_MAX_BYTES - 999)).toBeNull();
		const second = (await openSpool(SPOOL_MAX_BYTES - 1000))!;
		await first.close();
		expect(await openSpool(1001)).toBeNull();
		await second.close();
	});

	it('closes under a reader without losing the file or the room', async () => {
		const spool = (await openSpool(1_000_000))!;
		const file = await spool.add(bytesOf(1_000_000, 3));
		const reader = (await file.open()) as AsyncGenerator<Uint8Array>;
		await reader.next();

		const reading = Promise.allSettled([reader.next()]);
		await Promise.all([spool.close(), spool.close()]);
		await reading;
		expect(disk.opened[0]!.file.fd).toBe(-1);
		await expect(reader.next().then(() => reader.next())).rejects.toThrow();
	});

	it('keeps the rest in memory when a write fails, and what was written stays readable', async () => {
		const spool = (await openSpool(300_000))!;
		const written = [bytesOf(100_000, 3), bytesOf(100_000, 5), bytesOf(100_000, 7)];
		const files = [await spool.add(written[0]!)];
		disk.fault = () => {
			throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
		};
		files.push(await spool.add(written[1]!));
		disk.fault = null;
		files.push(await spool.add(written[2]!));

		expect(spool.inMemory).toBe(true);
		expect((await disk.opened[0]!.file.stat()).size).toBe(100_000);
		for (const [index, file] of files.entries()) {
			expect((await contents(file)).equals(Buffer.from(written[index]!))).toBe(true);
		}
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]![0]).toContain('ENOSPC');
		await spool.close();
	});

	it('holds archives in memory where no file can be written, reserves no room and logs once', async () => {
		const blocker = join(directory, 'file');
		await writeFile(blocker, '');
		process.env.TMPDIR = blocker;

		const spools = [];
		for (let count = 0; count < 3; count++) {
			const spool = (await openSpool(SPOOL_MAX_BYTES))!;
			const file = await spool.add(bytesOf(100_000, 3));
			expect(spool.inMemory).toBe(true);
			expect((await contents(file)).equals(Buffer.from(bytesOf(100_000, 3)))).toBe(true);
			spools.push(spool);
		}
		for (const spool of spools) await spool.close();
		expect(logged).toHaveBeenCalledTimes(1);

		process.env.TMPDIR = directory;
		const later = (await openSpool(1))!;
		expect(later.inMemory).toBe(false);
		await later.close();
	});

	it('leaves nothing behind when the process is killed, and holds one file in memory at a time', async () => {
		const child = spawn(process.execPath, ['--expose-gc', '--input-type=module', '-'], {
			env: { ...process.env, TMPDIR: directory },
			stdio: ['pipe', 'pipe', 'inherit']
		});
		const ended = new Promise((resolve) => child.on('exit', (_, signal) => resolve(signal)));
		child.stdin.end(`
			import { openSpool } from ${JSON.stringify(new URL('../../src/lib/server/delivery/spool.ts', import.meta.url).href)};
			const spool = await openSpool(200 * 1024 * 1024);
			const files = [];
			for (let count = 0; count < 20; count++) files.push(await spool.add(new Uint8Array(5 * 1024 * 1024).fill(count)));
			gc();
			console.log(JSON.stringify({ inMemory: spool.inMemory, held: process.memoryUsage().arrayBuffers }));
			setInterval(() => files.length, 1000);
		`);
		const line = await new Promise<Buffer>((resolve, reject) => {
			child.stdout.once('data', resolve);
			child.once('exit', () => reject(new Error('The child ended early.')));
		});
		child.kill('SIGKILL');
		expect(await ended).toBe('SIGKILL');

		const { inMemory, held } = JSON.parse(line.toString()) as { inMemory: boolean; held: number };
		expect(inMemory).toBe(false);
		expect(held).toBeLessThan(15 * 1024 * 1024);
		expect(await readdir(directory)).toEqual([]);
	});
});
