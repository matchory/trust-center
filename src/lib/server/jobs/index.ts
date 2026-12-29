import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { getConfig } from '../config';
import { getBranding } from '../content/branding';
import { hasGatedDocuments } from '../content/documents';
import { sendContentReminders } from '../content/reminders';
import { getDb } from '../db/instance';
import {
	announceStartedGrant,
	closeUnacceptedGrants,
	postponeUnaskedDeadlines,
	sendAcceptanceReminders,
	sendExpiryReminders
} from '../access/expiry';
import { runAuditSinkBatch, runAuditSinkShip } from '../auditsink';
import {
	accessRequest,
	auditEvent,
	magicLink,
	outboundEmail,
	requesterSession,
	staffSession
} from '../db/schema';
import { runEgressClaim, runEgressDeliveries } from '../egress';
import { faultFields } from '../fault';
import { getMailer, MailNotConfigured } from '../mail';
import { drainOutbox } from '../mail/queue';
import { activateWaitingGrants } from '../nda/activation';
import { acceptanceDueDaysSetting } from '../nda/settings';
import { drawUndrawnRecords } from '../nda/undrawn';
import {
	expireUnsentQuestions,
	sweepEventDeliveries,
	sweepRateLimits,
	sweepSettledMail
} from '../retention';
import { getStorage } from '../storage';
import { sweepStorage } from '../storage/sweep';
import { sweepUnconfirmedSubscriptions } from '../subscriptions';
import { notifySubscribers } from '../subscriptions/notify';
import { recordJobHealth } from './health';
import { closeJobLocks, getJobLocks, runJob } from './runner';
import type { Db } from '../db';
import { recordDueUpdates } from '../ops/content/updates';
import { expirePendingActions } from '../ops/pending';
import { sweepOAuthTokens } from '../oauth/tokens';
import { sweepUnusedClients } from '../oauth/clients';

export { runJob };

export async function cleanupExpiredSessions(db: Db): Promise<void> {
	const now = new Date();
	await db.delete(staffSession).where(lt(staffSession.expiresAt, now));
	await db.delete(requesterSession).where(lt(requesterSession.expiresAt, now));
	await db.delete(magicLink).where(lt(magicLink.expiresAt, now));
}

/** The purge never reaches somebody unconfirmed, so their personal data is cleared here. */
export async function sweepUnverifiedRequests(db: Db, linkTtlMinutes: number): Promise<void> {
	await db.transaction(async (tx) => {
		const swept = await tx
			.delete(accessRequest)
			.where(
				sql`${accessRequest.status} = 'unverified'
				    AND ${accessRequest.createdAt} < now() - make_interval(mins => ${linkTtlMinutes * 4})`
			)
			.returning({ id: accessRequest.id, email: accessRequest.submittedEmail });
		if (swept.length === 0) return;

		// Only `system` events: a staff row's address would be the operator's.
		await tx
			.update(auditEvent)
			.set({ ip: null, ua: null })
			.where(
				and(
					eq(auditEvent.actorType, 'system'),
					eq(auditEvent.subjectType, 'access_request'),
					inArray(
						auditEvent.subjectId,
						swept.map((row) => row.id)
					)
				)
			);

		const emails = [...new Set(swept.flatMap((row) => (row.email ? [row.email] : [])))];
		if (emails.length === 0) return;
		const settled = and(
			eq(outboundEmail.template, 'verify_request'),
			inArray(outboundEmail.to, emails),
			sql`NOT EXISTS (
				SELECT 1 FROM ${accessRequest}
				WHERE ${accessRequest.status} = 'unverified'
				  AND ${accessRequest.submittedEmail} = ${outboundEmail.to}
			)`
		);
		// A blanked mail could only fail to send.
		await tx
			.update(outboundEmail)
			.set({ status: 'failed' })
			.where(and(settled, eq(outboundEmail.status, 'pending')));
		await tx.update(outboundEmail).set({ to: '', payload: {} }).where(settled);
	});
}

export async function settleWaitingGrants(
	db: Db,
	options: {
		reminderDays: number;
		dueDays: number;
		locales: readonly string[];
		baseUrl: string;
		linkTtlMinutes: number;
	}
): Promise<void> {
	await activateWaitingGrants(db, {
		locales: options.locales,
		onStarted: (tx, grantId) => announceStartedGrant(tx, grantId, options)
	});
	await postponeUnaskedDeadlines(db, options);
	await sendAcceptanceReminders(db, options);
	await closeUnacceptedGrants(db, options);
}

export async function drainMailQueue(db: Db): Promise<void> {
	const { mail, baseUrl, magicLinkTtlMinutes } = getConfig();

	try {
		await drainOutbox(db, {
			limit: 25,
			mailer: getMailer(),
			from: mail.from,
			storage: getStorage(),
			context: {
				organization: (await getBranding(db)).organizationName,
				baseUrl,
				linkTtlMinutes: magicLinkTtlMinutes,
				canRequest: await hasGatedDocuments(db)
			}
		});
	} catch (cause) {
		// Queueing without draining is a supported configuration.
		if (cause instanceof MailNotConfigured) return;
		throw cause;
	}
}

interface Job {
	name: string;
	everyMs: number;
	run: (db: Db) => Promise<void>;
	// For network work, outside the lock and on a pooled connection: a remote host may take minutes.
	afterLock?: (db: Db) => Promise<void>;
}

export const JOBS: readonly Job[] = [
	{ name: 'mail:drain', everyMs: 15_000, run: drainMailQueue },
	{
		name: 'records:draw',
		everyMs: 60_000,
		run: (db) => drawUndrawnRecords(db, getStorage(), 'recent')
	},
	{
		name: 'records:retry',
		everyMs: 15 * 60 * 1000,
		run: (db) => drawUndrawnRecords(db, getStorage(), 'overdue')
	},
	{
		name: 'egress:deliver',
		everyMs: 15_000,
		run: runEgressClaim,
		afterLock: runEgressDeliveries
	},
	{
		name: 'auditsink:batch',
		everyMs: 60_000,
		run: runAuditSinkBatch,
		afterLock: runAuditSinkShip
	},
	{
		name: 'sessions:cleanup',
		everyMs: 60 * 60 * 1000,
		run: async (db) => {
			await cleanupExpiredSessions(db);
			await sweepOAuthTokens(db);
		}
	},
	{
		name: 'agents:expire',
		everyMs: 15 * 60 * 1000,
		run: async (db) => {
			await expirePendingActions(db, new Date());
		}
	},
	{
		name: 'requests:sweep',
		everyMs: 15 * 60 * 1000,
		run: async (db) => {
			await sweepUnverifiedRequests(db, getConfig().magicLinkTtlMinutes);
		}
	},
	{
		name: 'grants:remind',
		everyMs: 6 * 60 * 60 * 1000,
		run: async (db) => {
			const config = getConfig();
			await sendExpiryReminders(db, {
				reminderDays: config.accessGrantReminderDays,
				locales: config.locales
			});
			await settleWaitingGrants(db, {
				reminderDays: config.accessGrantReminderDays,
				dueDays: await acceptanceDueDaysSetting.get(db),
				locales: config.locales,
				baseUrl: config.baseUrl,
				linkTtlMinutes: config.magicLinkTtlMinutes
			});
		}
	},
	{
		name: 'content:remind',
		everyMs: 6 * 60 * 60 * 1000,
		run: async (db) => {
			const { locales, defaultLocale, baseUrl } = getConfig();
			await sendContentReminders(db, { locales, defaultLocale, baseUrl });
		}
	},
	{
		name: 'retention:sweep',
		everyMs: 6 * 60 * 60 * 1000,
		run: async (db) => {
			await sweepRateLimits(db, { olderThanHours: 24 });
			await sweepSettledMail(db, { retentionDays: getConfig().mailRetentionDays });
			await expireUnsentQuestions(db);
			await sweepUnconfirmedSubscriptions(db);
			await sweepEventDeliveries(db, { retentionDays: 30 });
			await sweepUnusedClients(db);
		}
	},
	{
		name: 'storage:sweep',
		everyMs: 24 * 60 * 60 * 1000,
		run: async (db) => {
			await sweepStorage(db, getStorage());
		}
	},
	{ name: 'updates:record', everyMs: 60_000, run: recordDueUpdates },
	{
		name: 'subscriptions:notify',
		everyMs: 15 * 60 * 1000,
		run: async (db) => {
			const config = getConfig();
			await notifySubscribers(db, {
				baseUrl: config.baseUrl,
				enabledLocales: config.locales,
				defaultLocale: config.defaultLocale
			});
		}
	}
];

/** On `globalThis`: the dev server runs `init` again per reload, and would stack a second set. */
const TIMERS = Symbol.for('trust-center.jobs.timers');
const holder = globalThis as typeof globalThis & { [TIMERS]?: NodeJS.Timeout[] };
const timers = (holder[TIMERS] ??= []);
const ticks = new Set<Promise<void>>();

/** One tick. Never rejects: a failure is logged, and the next tick tries again. */
export async function tickJob(job: Job): Promise<void> {
	let ok = true;
	try {
		const { afterLock } = job;
		const result = await runJob(
			getJobLocks(),
			job.name,
			() => job.run(getDb()),
			afterLock && (() => afterLock(getDb()))
		);
		if (!result.ran) return;
	} catch (cause) {
		ok = false;
		logJobError(job.name, cause);
	}

	try {
		await recordJobHealth(getDb(), job.name, ok);
	} catch (cause) {
		logJobError(job.name, cause);
	}
}

function logJobError(job: string, cause: unknown): void {
	console.error(JSON.stringify({ level: 'error', job, ...faultFields(cause) }));
}

/** Without this, a deployment restarted daily would never run `storage:sweep`. */
const FIRST_TICK_MAX_MS = 60_000;

export function startJobRunner(): void {
	stopJobRunner();

	for (const job of JOBS) {
		const tick = () => {
			const running = tickJob(job).finally(() => ticks.delete(running));
			ticks.add(running);
		};

		const first = setTimeout(
			() => {
				tick();
				const timer = setInterval(tick, job.everyMs);
				timer.unref();
				timers.push(timer);
			},
			Math.random() * Math.min(job.everyMs, FIRST_TICK_MAX_MS)
		);

		first.unref();
		timers.push(first);
	}
}

export function stopJobRunner(): void {
	for (const timer of timers) clearInterval(timer);
	timers.length = 0;
}

/** Waits for the ticks under way: they still need the database. */
export async function shutdownJobRunner(): Promise<void> {
	stopJobRunner();
	await Promise.all(ticks);
	await closeJobLocks();
}
