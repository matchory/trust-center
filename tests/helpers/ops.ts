import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import * as schema from '../../src/lib/server/db/schema';
import type { StaffRole } from '../../src/lib/server/auth/roles';
import { seedStaff } from '../setup/fixtures';

/**
 * The database and the schema. Imported when called rather than at the top of
 * a test file, because a file sets its environment in `beforeAll` and the
 * instance reads it on first use.
 */
export async function dbModules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	return { db: getDb(), schema };
}

/** `dbModules` and the operations layer, every operation registered. */
export async function opsModules() {
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const { confirmPendingAction } = await import('../../src/lib/server/ops/pending');
	return { ...(await dbModules()), getOperation, runOperation, confirmPendingAction };
}

/** What `promise` was refused with; a promise that settles fails the test. */
export async function caught<T = unknown>(promise: Promise<unknown>): Promise<T> {
	try {
		await promise;
	} catch (error) {
		return error as T;
	}
	throw new Error('expected a refusal');
}

/** A person acting in the console. */
export const inConsole = (staffId: string) => ({
	kind: 'staff' as const,
	staffId,
	via: { kind: 'console' as const }
});

/**
 * The people and agents one test file creates, and their removal. Each file
 * holds its own, so `release` deletes only the rows that file made (CLAUDE.md:
 * deletes scoped to rows the file created), and it deletes them in the order
 * their references need: pending actions and grants before the clients and
 * staff they name. A file deletes its own content first, since content can
 * name a staff row.
 */
export function trackPeople() {
	const staff: string[] = [];
	const grants: string[] = [];
	const clients: string[] = [];

	/** A staff row, an approver unless `role` says otherwise. */
	async function person(role: StaffRole = 'approver'): Promise<string> {
		const { db } = await dbModules();
		const id = await seedStaff(db);
		staff.push(id);
		if (role !== 'approver') {
			await db.update(schema.staffUser).set({ role }).where(eq(schema.staffUser.id, id));
		}
		return id;
	}

	/** `staffId`'s agent: a client and a grant, as the OAuth flow would leave them. */
	async function agentOf(staffId: string) {
		const { db } = await dbModules();
		const [client] = await db
			.insert(schema.oauthClient)
			.values({
				clientIdUrl: `https://agent-${randomUUID()}.example/client.json`,
				host: 'agent.example',
				metadata: {},
				fetchedAt: new Date(),
				cacheUntil: new Date()
			})
			.returning({ id: schema.oauthClient.id });
		clients.push(client!.id);
		const [grant] = await db
			.insert(schema.oauthGrant)
			.values({
				staffUserId: staffId,
				clientId: client!.id,
				clientHost: 'agent.example',
				resource: 'https://trust.example.com/mcp',
				consentedRole: 'admin'
			})
			.returning({ id: schema.oauthGrant.id });
		grants.push(grant!.id);
		return {
			kind: 'staff' as const,
			staffId,
			via: { kind: 'oauth' as const, grantId: grant!.id, clientHost: 'agent.example' }
		};
	}

	async function release(): Promise<void> {
		const { db } = await dbModules();
		if (grants.length > 0) {
			await db.delete(schema.pendingAction).where(inArray(schema.pendingAction.grantId, grants));
			await db.delete(schema.oauthGrant).where(inArray(schema.oauthGrant.id, grants));
		}
		if (clients.length > 0) {
			await db.delete(schema.oauthClient).where(inArray(schema.oauthClient.id, clients));
		}
		if (staff.length > 0) {
			await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, staff));
		}
	}

	return { staff, grants, person, agentOf, release };
}

export type Agent = Awaited<ReturnType<ReturnType<typeof trackPeople>['agentOf']>>;
export type Actor = ReturnType<typeof inConsole> | Agent;

/** How a request to show an item ends while no reader has a text of it. */
export const NO_TEXT =
	'. It has no text in a language of the portal yet: nothing appears until one is added';
