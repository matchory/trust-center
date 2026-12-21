import { execFileSync } from 'node:child_process';
import { createSocket, type Socket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { oauthClient, oauthGrant, staffUser } from '../../src/lib/server/db/schema';
import { seedStaff } from '../setup/fixtures';
import {
	assertRedirectAllowed,
	resolveAll,
	resolveClient,
	sweepUnusedClients,
	type DocumentResponse
} from '../../src/lib/server/oauth/clients';
import { fetchPinned, isPublicAddress } from '../../src/lib/server/oauth/fetch-guard';

/**
 * A client is who its metadata document says it is, fetched from where its id
 * says (operations spec §Identity and OAuth). The id is a URL a stranger
 * supplies, so fetching it is a request the server makes on their behalf: only
 * to public addresses, to the address that was checked, small and quick.
 */
let db: Db;
let close: () => Promise<void>;
const urls: string[] = [];

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	if (urls.length > 0) await db.delete(oauthClient).where(inArray(oauthClient.clientIdUrl, urls));
	await close();
});

const PUBLIC = '93.184.216.34';

function clientUrl(): string {
	const url = `https://agent-${randomUUID().slice(0, 8)}.example/oauth/client.json`;
	urls.push(url);
	return url;
}

function document(url: string, overrides: Record<string, unknown> = {}) {
	const host = new URL(url).host;
	return {
		client_id: url,
		client_name: 'An Agent',
		redirect_uris: [`https://${host}/callback`, 'http://127.0.0.1/callback'],
		token_endpoint_auth_method: 'none',
		...overrides
	};
}

/** A fetch that serves `body` and counts its calls, for the rules above the socket. */
function serving(body: unknown, init: Partial<DocumentResponse> = {}) {
	const calls: { url: string; address: string }[] = [];
	const fetchDocument = async (url: URL, address: string): Promise<DocumentResponse> => {
		calls.push({ url: url.href, address });
		return { status: 200, cacheControl: 'max-age=600', body: JSON.stringify(body), ...init };
	};
	return { calls, fetchDocument };
}

async function refusal(promise: Promise<unknown>): Promise<{ code: string; message: string }> {
	try {
		await promise;
	} catch (error) {
		return error as { code: string; message: string };
	}
	throw new Error('expected the client to be refused');
}

describe('resolveClient', () => {
	it('accepts an https document on a public host and caches it', async () => {
		const url = clientUrl();
		const { calls, fetchDocument } = serving(document(url));
		const opts = { fetchDocument, resolveHost: async () => [PUBLIC] };

		const client = await resolveClient(db, url, opts);
		expect(client).toMatchObject({
			clientIdUrl: url,
			host: new URL(url).host,
			name: 'An Agent',
			redirectUris: document(url).redirect_uris
		});
		expect(calls).toEqual([{ url, address: PUBLIC }]);

		await resolveClient(db, url, opts);
		expect(calls).toHaveLength(1);
	});

	// The name and homepage are the client's own claims, shown on the consent
	// page: a bidirectional override could make one read as another, a control
	// character could break the line, and an unbounded name could crowd the page.
	it('keeps a name and homepage fit to show, and stores them so', async () => {
		const url = clientUrl();
		const name = `\u202eGood\u202c Agent\u0007\u2066x\u2069${'y'.repeat(200)}`;
		const about = `https://${new URL(url).host}/about`;
		const { fetchDocument } = serving(document(url, { client_name: name, client_uri: about }));

		const client = await resolveClient(db, url, {
			fetchDocument,
			resolveHost: async () => [PUBLIC]
		});

		expect(client.name).toMatch(/^Good Agentx(y)+$/);
		expect(Array.from(client.name!).length).toBe(80);
		expect(client.homepage).toBe(about);
		const [row] = await db.select().from(oauthClient).where(eq(oauthClient.clientIdUrl, url));
		expect(row!.metadata).toMatchObject({
			client_name: client.name,
			client_uri: about
		});
	});

	it('keeps no character that breaks the line, hides or reorders text in a name', async () => {
		const url = clientUrl();
		// Line and paragraph separators, zero-width characters, a soft hyphen, a
		// byte-order mark, a tag character and a Hangul filler: each either
		// breaks the line or shows as nothing, so the name read is not the name.
		const name = 'Cl\u2028au\u2029de\u200b \u200dCo\u00adde\ufeff\u2060\u{e0041}\u3164';
		const { fetchDocument } = serving(document(url, { client_name: name }));

		const client = await resolveClient(db, url, {
			fetchDocument,
			resolveHost: async () => [PUBLIC]
		});

		expect(client.name).toBe('Claude Code');
	});

	it('keeps a homepage on a subdomain of the client document’s host', async () => {
		const url = clientUrl();
		const host = new URL(url).hostname;
		const { fetchDocument } = serving(document(url, { client_uri: `https://www.${host}/` }));

		const client = await resolveClient(db, url, {
			fetchDocument,
			resolveHost: async () => [PUBLIC]
		});

		expect(client.homepage).toBe(`https://www.${host}/`);
	});

	it.each([
		['a name of nothing but control characters', { client_name: '\u0000\u202e\u0009' }],
		['a homepage that is not https', { client_uri: 'http://agent.example/' }],
		['a homepage that is not a URL', { client_uri: 'about the agent' }],
		['a homepage with credentials', { client_uri: 'https://user:pw@agent.example/' }],
		// The client's own claim of a homepage, shown beside its own claim of a
		// name: on another host the two together could read as anybody's.
		['a homepage on another host', { client_uri: 'https://claude.ai/' }],
		['a homepage on a host that only ends like it', { client_uri: 'https://evilagent.example/' }],
		['a homepage on the parent of its host', { client_uri: 'https://example/' }]
	])('shows nothing for %s', async (_name, overrides) => {
		const url = clientUrl();
		const { fetchDocument } = serving(document(url, overrides));

		const client = await resolveClient(db, url, {
			fetchDocument,
			resolveHost: async () => [PUBLIC]
		});

		expect(client.host).toBe(new URL(url).host);
		if ('client_name' in overrides) expect(client.name).toBeNull();
		if ('client_uri' in overrides) expect(client.homepage).toBeNull();
	});

	it('refuses http', async () => {
		const url = clientUrl().replace('https:', 'http:');
		const { fetchDocument } = serving({});
		expect(
			await refusal(resolveClient(db, url, { fetchDocument, resolveHost: async () => [PUBLIC] }))
		).toMatchObject({ code: 'invalid_client' });
	});

	it.each([
		'10.1.2.3',
		'127.0.0.1',
		'169.254.169.254',
		'172.16.0.1',
		'192.168.1.1',
		'100.64.0.1',
		'0.0.0.0',
		'::1',
		'fc00::1',
		'fe80::1',
		'::ffff:10.0.0.1'
	])('refuses a host resolving to %s', async (address) => {
		const url = clientUrl();
		const { calls, fetchDocument } = serving(document(url));
		expect(
			await refusal(resolveClient(db, url, { fetchDocument, resolveHost: async () => [address] }))
		).toMatchObject({ code: 'invalid_client' });
		expect(calls).toHaveLength(0);
	});

	it('refuses when any resolved address is private', async () => {
		const url = clientUrl();
		const { calls, fetchDocument } = serving(document(url));
		expect(
			await refusal(
				resolveClient(db, url, { fetchDocument, resolveHost: async () => [PUBLIC, '10.0.0.5'] })
			)
		).toMatchObject({ code: 'invalid_client' });
		expect(calls).toHaveLength(0);
	});

	it('refuses a document whose client_id differs from its URL', async () => {
		const url = clientUrl();
		const { fetchDocument } = serving(document(url, { client_id: 'https://elsewhere.example/c' }));
		expect(
			await refusal(resolveClient(db, url, { fetchDocument, resolveHost: async () => [PUBLIC] }))
		).toMatchObject({ code: 'invalid_client' });
	});

	it('refuses a document that is not a public client', async () => {
		const url = clientUrl();
		const { fetchDocument } = serving(
			document(url, { token_endpoint_auth_method: 'private_key_jwt' })
		);
		expect(
			await refusal(resolveClient(db, url, { fetchDocument, resolveHost: async () => [PUBLIC] }))
		).toMatchObject({ code: 'invalid_client' });
	});

	it('refuses a host that does not resolve, as invalid_client', async () => {
		const url = clientUrl();
		const { fetchDocument } = serving(document(url));
		expect(
			await refusal(
				resolveClient(db, url, {
					fetchDocument,
					resolveHost: async () => {
						throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
					}
				})
			)
		).toMatchObject({ code: 'invalid_client' });
	});

	// The endpoint is unauthenticated, so what a refusal says is what a stranger
	// learns about this server's network: whether a name resolves, where to,
	// whether a port answers and with what. One sentence for all of it; the
	// difference goes to the log.
	it('says the same thing however reaching the document failed', async () => {
		const logged = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const failing = (opts: Parameters<typeof resolveClient>[2]) => {
			const url = clientUrl();
			return refusal(resolveClient(db, url, opts)).then((error) => ({
				code: error.code,
				description: (error as unknown as { description: string }).description
			}));
		};
		try {
			const { fetchDocument } = serving({});
			const answers = [
				await failing({
					fetchDocument,
					resolveHost: async () => {
						throw Object.assign(new Error('queryA ENOTFOUND intranet.corp'), { code: 'ENOTFOUND' });
					}
				}),
				await failing({ fetchDocument, resolveHost: async () => [] }),
				await failing({ fetchDocument, resolveHost: async () => ['10.0.0.5'] }),
				await failing({
					resolveHost: async () => [PUBLIC],
					fetchDocument: async () => {
						throw new Error('connect ECONNREFUSED 93.184.216.34:443');
					}
				}),
				await failing({
					resolveHost: async () => [PUBLIC],
					fetchDocument: serving({}, { status: 503 }).fetchDocument
				})
			];

			expect(answers[0]).toEqual({
				code: 'invalid_client',
				description: 'client metadata document could not be fetched'
			});
			for (const answer of answers) expect(answer).toEqual(answers[0]);

			// What was withheld is in the log, once per refusal.
			const lines = logged.mock.calls.map(([line]) => String(line));
			expect(lines).toHaveLength(answers.length);
			expect(lines[0]).toContain('ENOTFOUND');
			expect(lines[2]).toContain('10.0.0.5');
			expect(lines[3]).toContain('ECONNREFUSED');
			expect(lines[4]).toContain('503');
		} finally {
			logged.mockRestore();
		}
	});

	it('refuses a redirect or an error status', async () => {
		const url = clientUrl();
		const { fetchDocument } = serving(document(url), { status: 302 });
		expect(
			await refusal(resolveClient(db, url, { fetchDocument, resolveHost: async () => [PUBLIC] }))
		).toMatchObject({ code: 'invalid_client' });
	});

	it('refetches after cacheUntil', async () => {
		const url = clientUrl();
		const { calls, fetchDocument } = serving(document(url));
		const opts = { fetchDocument, resolveHost: async () => [PUBLIC] };
		const start = new Date();

		await resolveClient(db, url, { ...opts, now: start });
		// max-age=600 is ten minutes; eleven later the cached copy is stale.
		await resolveClient(db, url, { ...opts, now: new Date(start.getTime() + 11 * 60_000) });
		expect(calls).toHaveLength(2);
	});

	it('bounds the cache lifetime to between five minutes and a day', async () => {
		const short = clientUrl();
		const start = new Date();
		const { calls, fetchDocument } = serving(document(short), { cacheControl: 'max-age=1' });
		const opts = { fetchDocument, resolveHost: async () => [PUBLIC] };
		await resolveClient(db, short, { ...opts, now: start });
		await resolveClient(db, short, { ...opts, now: new Date(start.getTime() + 4 * 60_000) });
		expect(calls).toHaveLength(1);

		const long = clientUrl();
		const year = serving(document(long), { cacheControl: 'max-age=31536000' });
		const yearOpts = { fetchDocument: year.fetchDocument, resolveHost: async () => [PUBLIC] };
		await resolveClient(db, long, { ...yearOpts, now: start });
		await resolveClient(db, long, {
			...yearOpts,
			now: new Date(start.getTime() + 25 * 60 * 60_000)
		});
		expect(year.calls).toHaveLength(2);
	});
});

/**
 * A nameserver on loopback that answers an A or AAAA question from `records`,
 * with no data for a family it has nothing for, or not at all when `silent`.
 */
async function nameserver(
	records: { A?: string; AAAA?: string },
	silent = false
): Promise<{ address: string; questions: number[]; close: () => void }> {
	const socket: Socket = createSocket('udp4');
	const questions: number[] = [];
	socket.on('message', (query, from) => {
		// Header (12 bytes), then the one question: a name ending in a zero byte,
		// a type and a class.
		let end = 12;
		while (query[end] !== 0) end += query[end]! + 1;
		const type = query.readUInt16BE(end + 1);
		questions.push(type);
		if (silent) return;

		const data =
			type === 1 && records.A
				? Buffer.from(records.A.split('.').map(Number))
				: type === 28 && records.AAAA
					? Buffer.from(
							records.AAAA.split(':').flatMap((group) => {
								const value = parseInt(group, 16);
								return [value >> 8, value & 0xff];
							})
						)
					: null;
		const header = Buffer.from(query.subarray(0, 12));
		header.writeUInt16BE(0x8180, 2);
		header.writeUInt16BE(data ? 1 : 0, 6);
		header.writeUInt16BE(0, 8);
		header.writeUInt16BE(0, 10);
		const parts = [header, query.subarray(12, end + 5)];
		if (data) {
			// The name as a pointer back to the question, then type, class IN, a
			// ttl and the address.
			const answer = Buffer.alloc(12);
			answer.writeUInt16BE(0xc00c, 0);
			answer.writeUInt16BE(type, 2);
			answer.writeUInt16BE(1, 4);
			answer.writeUInt32BE(60, 6);
			answer.writeUInt16BE(data.length, 10);
			parts.push(answer, data);
		}
		socket.send(Buffer.concat(parts), from.port, from.address);
	});
	socket.bind(0, '127.0.0.1');
	await once(socket, 'listening');
	return {
		address: `127.0.0.1:${socket.address().port}`,
		questions,
		close: () => socket.close()
	};
}

describe('resolveAll', () => {
	it('returns the addresses of both families', async () => {
		const server = await nameserver({ A: PUBLIC, AAAA: '2606:2800:220:1:248:1893:25c8:1946' });
		try {
			expect((await resolveAll('agent.example', { servers: [server.address] })).sort()).toEqual(
				['2606:2800:220:1:248:1893:25c8:1946', PUBLIC].sort()
			);
			expect(server.questions.sort()).toEqual([1, 28]);
		} finally {
			server.close();
		}
	});

	it('returns one family when the host has no record of the other', async () => {
		const server = await nameserver({ A: PUBLIC });
		try {
			expect(await resolveAll('agent.example', { servers: [server.address] })).toEqual([PUBLIC]);
		} finally {
			server.close();
		}
	});

	// A public A record does not make the host public: the connection is pinned
	// to one address, but a host that also answers with a private one is refused.
	it.each([
		['a private AAAA beside a public A', { A: PUBLIC, AAAA: 'fd00:0:0:0:0:0:0:1' }],
		['a private A beside a public AAAA', { A: '10.0.0.5', AAAA: '2606:2800:220:1:0:0:0:1' }]
	])('a client whose host has %s is refused', async (_name, records) => {
		const server = await nameserver(records);
		const url = clientUrl();
		const { calls, fetchDocument } = serving(document(url));
		try {
			expect(
				await refusal(
					resolveClient(db, url, {
						fetchDocument,
						resolveHost: (host) => resolveAll(host, { servers: [server.address] })
					})
				)
			).toMatchObject({ code: 'invalid_client' });
			// Both families were asked, so the refusal is the vetting's.
			expect(server.questions.sort()).toEqual([1, 28]);
			expect(calls).toHaveLength(0);
		} finally {
			server.close();
		}
	});

	it('a client whose host has no address in either family is refused', async () => {
		const server = await nameserver({});
		const url = clientUrl();
		const { calls, fetchDocument } = serving(document(url));
		try {
			expect(
				await refusal(
					resolveClient(db, url, {
						fetchDocument,
						resolveHost: (host) => resolveAll(host, { servers: [server.address] })
					})
				)
			).toMatchObject({ code: 'invalid_client' });
			expect(server.questions.sort()).toEqual([1, 28]);
			expect(calls).toHaveLength(0);
		} finally {
			server.close();
		}
	});

	it('answers for an address written as the host without asking anyone', async () => {
		const server = await nameserver({ A: PUBLIC }, true);
		try {
			expect(await resolveAll('10.0.0.5', { servers: [server.address] })).toEqual(['10.0.0.5']);
			expect(server.questions).toHaveLength(0);
		} finally {
			server.close();
		}
	});

	// More slow lookups than libuv has threads. `dns.lookup` runs on that pool,
	// and a timeout that only stops waiting leaves each one holding a thread, so
	// every file read and every other lookup in the process waits behind them.
	it('gives up on a silent nameserver, and holds nothing while it waits', async () => {
		const server = await nameserver({}, true);
		try {
			const started = Date.now();
			const slow = Array.from({ length: 8 }, (_, i) =>
				resolveAll(`slow-${i}.example`, { servers: [server.address], timeoutMs: 1500 }).then(
					() => 'resolved',
					() => 'refused'
				)
			);
			// The pool is free while all eight are outstanding.
			await lookup('localhost');
			expect(Date.now() - started).toBeLessThan(1000);

			expect(await Promise.all(slow)).toEqual(Array(8).fill('refused'));
			expect(server.questions.length).toBeGreaterThanOrEqual(16);
			expect(Date.now() - started).toBeLessThan(3000);
		} finally {
			server.close();
		}
	});
});

// Anyone who asks `/auth/oauth/authorize` about a client makes a row for it, and
// most are never consented to.
describe('sweepUnusedClients', () => {
	const DAY = 86_400_000;

	async function client(fetchedAt: Date): Promise<string> {
		const [row] = await db
			.insert(oauthClient)
			.values({
				clientIdUrl: clientUrl(),
				host: 'agent.example',
				metadata: {},
				fetchedAt,
				cacheUntil: new Date(fetchedAt.getTime() + 300_000)
			})
			.returning({ id: oauthClient.id });
		return row!.id;
	}

	it('deletes a client nobody consented to, a day after it was last fetched', async () => {
		const stale = await client(new Date(Date.now() - DAY - 60_000));
		const recent = await client(new Date(Date.now() - DAY + 60_000));
		// Consented to once, and the grant since ended: grants are never deleted
		// and name their client, so the client stays.
		const granted = await client(new Date(Date.now() - 30 * DAY));
		const staffId = await seedStaff(db);
		const [grant] = await db
			.insert(oauthGrant)
			.values({
				staffUserId: staffId,
				clientId: granted,
				clientHost: 'agent.example',
				resource: 'https://trust.example.com/mcp',
				consentedRole: 'admin',
				revokedAt: new Date()
			})
			.returning({ id: oauthGrant.id });
		try {
			await sweepUnusedClients(db);

			const left = await db
				.select({ id: oauthClient.id })
				.from(oauthClient)
				.where(inArray(oauthClient.id, [stale, recent, granted]));
			expect(left.map((row) => row.id).sort()).toEqual([recent, granted].sort());
		} finally {
			await db.delete(oauthGrant).where(eq(oauthGrant.id, grant!.id));
			await db.delete(staffUser).where(eq(staffUser.id, staffId));
		}
	});
});

describe('assertRedirectAllowed', () => {
	const client = {
		id: 'c',
		clientIdUrl: 'https://agent.example/client.json',
		host: 'agent.example',
		name: null,
		homepage: null,
		redirectUris: ['https://agent.example/callback', 'http://127.0.0.1/callback']
	};

	it('accepts a listed redirect on the client’s host', () => {
		expect(() => assertRedirectAllowed(client, 'https://agent.example/callback')).not.toThrow();
	});

	it('refuses a redirect_uri on another host', () => {
		expect(() =>
			assertRedirectAllowed(
				{ ...client, redirectUris: [...client.redirectUris, 'https://evil.example/callback'] },
				'https://evil.example/callback'
			)
		).toThrow(expect.objectContaining({ code: 'invalid_request' }));
	});

	it('refuses a redirect the document does not list', () => {
		expect(() => assertRedirectAllowed(client, 'https://agent.example/other')).toThrow(
			expect.objectContaining({ code: 'invalid_request' })
		);
	});

	it('allows a loopback redirect_uri (http://127.0.0.1:<any port>/…)', () => {
		expect(() => assertRedirectAllowed(client, 'http://127.0.0.1:53682/callback')).not.toThrow();
		expect(() => assertRedirectAllowed(client, 'http://127.0.0.1:53682/elsewhere')).toThrow();
	});
});

describe('isPublicAddress', () => {
	it('tells a public address from every reserved range the fetch must not reach', () => {
		expect(isPublicAddress('93.184.216.34')).toBe(true);
		expect(isPublicAddress('2606:2800:220:1::1')).toBe(true);
		for (const address of ['10.0.0.1', '127.0.0.1', '169.254.0.1', '::1', 'fd00::1', '224.0.0.1']) {
			expect(isPublicAddress(address), address).toBe(false);
		}
	});

	// Each of these tunnels or translates to an IPv4 address, or is deprecated
	// site-local space: a name resolving to one could reach a private host.
	it.each([
		['local-use NAT64, 64:ff9b:1::/48', '64:ff9b:1::a00:1'],
		['6to4, 2002::/16', '2002:a00:1::1'],
		['Teredo, 2001::/32', '2001:0:4136:e378:8000:63bf:3fff:fdd2'],
		['IPv4-compatible, ::/96', '::a00:1'],
		['site-local, fec0::/10', 'fec0::1'],
		['6to4 relay anycast, 192.88.99.0/24', '192.88.99.1']
	])('refuses %s', (_name, address) => {
		expect(isPublicAddress(address)).toBe(false);
	});

	it('still lets public addresses near those ranges through', () => {
		for (const address of ['8.8.8.8', '192.88.100.1', '2001:4860:4860::8888', '2003::1']) {
			expect(isPublicAddress(address), address).toBe(true);
		}
	});
});

/**
 * The socket half, against a real TLS server for a host name that resolves
 * nowhere: reaching it at all proves the request went to the pinned address,
 * with the name kept for SNI and the certificate check.
 */
describe('fetchPinned', () => {
	let tls: { key: string; cert: string };
	const HOST = 'client-document.test';

	beforeAll(() => {
		const dir = mkdtempSync(join(tmpdir(), 'cimd-tls-'));
		execFileSync('openssl', [
			'req',
			'-x509',
			'-newkey',
			'rsa:2048',
			'-nodes',
			'-keyout',
			join(dir, 'key.pem'),
			'-out',
			join(dir, 'cert.pem'),
			'-days',
			'1',
			'-subj',
			`/CN=${HOST}`,
			'-addext',
			`subjectAltName=DNS:${HOST}`
		]);
		tls = {
			key: readFileSync(join(dir, 'key.pem'), 'utf8'),
			cert: readFileSync(join(dir, 'cert.pem'), 'utf8')
		};
	});

	async function serve(handler: Parameters<typeof createServer>[1]) {
		const server = createServer({ key: tls.key, cert: tls.cert }, handler);
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		const address = server.address();
		if (address === null || typeof address === 'string') throw new Error('no port');
		return {
			url: new URL(`https://${HOST}:${address.port}/client.json`),
			close: () => {
				server.closeAllConnections();
				server.close();
			}
		};
	}

	it('connects to the vetted address with the original host for TLS', async () => {
		const server = await serve((request, response) => {
			response.setHeader('cache-control', 'max-age=60');
			response.end(JSON.stringify({ host: request.headers.host }));
		});
		try {
			const result = await fetchPinned(server.url, '127.0.0.1', { ca: tls.cert });
			expect(result.status).toBe(200);
			expect(result.cacheControl).toBe('max-age=60');
			expect(JSON.parse(result.body)).toEqual({ host: server.url.host });
		} finally {
			server.close();
		}
	});

	it('refuses a document over 16 KiB', async () => {
		const server = await serve((_request, response) => response.end('x'.repeat(17 * 1024)));
		try {
			await expect(fetchPinned(server.url, '127.0.0.1', { ca: tls.cert })).rejects.toThrow(
				/larger than 16384 bytes/
			);
		} finally {
			server.close();
		}
	});

	// A web page's head is all the logo lookup reads, so its first part is kept
	// rather than the whole page refused.
	it('keeps the first maxBytes of a longer body when asked for part of it', async () => {
		const server = await serve((_request, response) => {
			response.setHeader('content-type', 'text/html; charset=utf-8');
			response.end('a'.repeat(1000) + 'b'.repeat(1000));
		});
		try {
			const result = await fetchPinned(server.url, '127.0.0.1', {
				ca: tls.cert,
				maxBytes: 1000,
				partial: true
			});
			expect(result.body).toBe('a'.repeat(1000));
			expect(result.contentType).toBe('text/html; charset=utf-8');
		} finally {
			server.close();
		}
	});

	it('reports a redirect with its location rather than following it', async () => {
		const server = await serve((_request, response) => {
			response.writeHead(302, { location: 'https://elsewhere.test/' });
			response.end();
		});
		try {
			const result = await fetchPinned(server.url, '127.0.0.1', { ca: tls.cert });
			expect(result).toMatchObject({ status: 302, location: 'https://elsewhere.test/' });
		} finally {
			server.close();
		}
	});

	it('refuses after the time limit', async () => {
		const server = await serve(() => {
			/* never answers */
		});
		try {
			await expect(
				fetchPinned(server.url, '127.0.0.1', { ca: tls.cert, timeoutMs: 300 })
			).rejects.toThrow(/time/);
		} finally {
			server.close();
		}
	});

	// An idle timeout alone resets on every byte: a server dripping one byte
	// just inside it would hold the request open for hours.
	it('refuses a document that drips past the time limit', async () => {
		const server = await serve((_request, response) => {
			response.writeHead(200);
			const drip = setInterval(() => response.write('x'), 100);
			response.on('close', () => clearInterval(drip));
		});
		try {
			const started = Date.now();
			await expect(
				fetchPinned(server.url, '127.0.0.1', { ca: tls.cert, timeoutMs: 300 })
			).rejects.toThrow(/time/);
			expect(Date.now() - started).toBeLessThan(1500);
		} finally {
			server.close();
		}
	});

	it('does not follow a redirect', async () => {
		const server = await serve((_request, response) => {
			response.statusCode = 302;
			response.setHeader('location', 'https://169.254.169.254/latest/meta-data');
			response.end();
		});
		try {
			const result = await fetchPinned(server.url, '127.0.0.1', { ca: tls.cert });
			expect(result.status).toBe(302);
		} finally {
			server.close();
		}
	});
});
