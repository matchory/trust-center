import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { getConfig } from '../config';
import { hasRequestableDocument } from '../access/requests';
import { getBranding } from '../content/branding';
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
	outboundEmail,
	requesterSession,
	staffSession
} from '../db/schema';
import { runEgressClaim, runEgressDeliveries } from '../egress';
import { getMailer, MailNotConfigured } from '../mail';
import { drainOutbox } from '../mail/queue';
import { activateWaitingGrants } from '../nda/activation';
import { acceptanceDueDays } from '../nda/settings';
import {
	expireUnsentQuestions,
	redactDeliveredMail,
	sweepEventDeliveries,
	sweepRateLimits
} from '../retention';
import { getStorage } from '../storage';
import { sweepStorage } from '../storage/sweep';
import { sweepUnconfirmedSubscriptions } from '../subscriptions';
import { notifySubscribers } from '../subscriptions/notify';
import { runJob } from './runner';
import type { Db } from '../db';
import { expirePendingActions } from '../ops/pending';
import { sweepOAuthTokens } from '../oauth/tokens';
import { sweepUnusedClients } from '../oauth/clients';

export { runJob };

/** Expired sessions are dead weight on every validation and a retention risk. */
export async function cleanupExpiredSessions(db: Db): Promise<void> {
	const now = new Date();
	await db.delete(staffSession).where(lt(staffSession.expiresAt, now));
	await db.delete(requesterSession).where(lt(requesterSession.expiresAt, now));
}

/**
 * An unverified request holds an email address nobody has proven they control.
 * Once its magic link can no longer be used it has no purpose, so it does not
 * linger. The window is a multiple of the link TTL so a slow mail relay cannot
 * delete a request out from under a prospect who is about to click.
 *
 * The submission's audit event ip and ua and its confirmation mail are cleared with the row:
 * nobody unconfirmed becomes a requester, so the purge never reaches them.
 */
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

		// The mail names no request, so it is found by its address, sparing one that a surviving
		// unverified request for that address still needs.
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
		// A queued one carries a lapsed link, and blanked it could only fail.
		await tx
			.update(outboundEmail)
			.set({ status: 'failed' })
			.where(and(settled, eq(outboundEmail.status, 'pending')));
		await tx.update(outboundEmail).set({ to: '', payload: {} }).where(settled);
	});
}

/**
 * The waiting grants' part of `grants:remind`, in the order that matters. What a
 * grant owes follows its documents, so first come the grants nobody is asked to
 * sign for: their deadline moves, and those that can deliver start. Only then
 * may a holder be told an agreement is outstanding, or lose the approval for it.
 */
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
	await postponeUnaskedDeadlines(db, options);
	await activateWaitingGrants(db, {
		locales: options.locales,
		onStarted: (tx, grantId) => announceStartedGrant(tx, grantId, options)
	});
	await sendAcceptanceReminders(db, options);
	await closeUnacceptedGrants(db, options);
}

/** Drains the outbound queue, resolving the mailer and from-address here. */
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
				canRequest: await hasRequestableDocument(db)
			}
		});
	} catch (cause) {
		// A deployment with no SMTP_URL is a valid configuration — `pnpm build`
		// and the unit suite both run that way. Queueing without draining is the
		// documented behaviour, not an error to log every fifteen seconds.
		if (cause instanceof MailNotConfigured) return;
		throw cause;
	}
}

interface Job {
	name: string;
	everyMs: number;
	/** Runs under the advisory lock. */
	run: (db: Db) => Promise<void>;
	/**
	 * Runs after the lock's transaction has committed, on a pooled connection.
	 * For work that talks to the network.
	 *
	 * `runJob` wraps `run` in `db.transaction`, so without this phase the lock
	 * connection sits `idle in transaction` for the whole tick — up to 250
	 * seconds for a 25-row egress batch on a 10 s timeout. That pins the xmin
	 * horizon so autovacuum reclaims nothing on `ratelimit` and
	 * `outbound_email`, is killed outright by
	 * `idle_in_transaction_session_timeout`, and holds two of the pool's ten
	 * connections behind which request-path queries queue. `mail:drain` gets
	 * away with the single-phase shape because it talks to one configured relay
	 * on a short timeout; egress talks to arbitrary operator-supplied hosts
	 * (spec §5.1).
	 *
	 * Only runs when `run` actually held the lock: if another replica had it,
	 * this replica claimed nothing and has nothing to deliver.
	 *
	 * The consequence is worth stating rather than discovering later:
	 * `trustcenter.job.tick.duration` covers phase one only. The `event deliver`
	 * spans and `trustcenter.egress.delivery.duration` cover phase two, which is
	 * where the time goes.
	 */
	afterLock?: (db: Db) => Promise<void>;
}

export const JOBS: readonly Job[] = [
	// Short, because a magic link arriving a minute late is a person waiting.
	{ name: 'mail:drain', everyMs: 15_000, run: drainMailQueue },
	// Fifteen seconds, matching mail:drain and on the same reasoning: a magic
	// link a minute late is a person waiting, and a Teams notice fifteen
	// minutes late is a defect (spec §5.1).
	{
		name: 'egress:deliver',
		everyMs: 15_000,
		run: runEgressClaim,
		afterLock: runEgressDeliveries
	},
	// Sixty seconds rather than mail's and egress's fifteen: the latency budget
	// for the audit sink is minutes to hours, and a batch is worth more than a
	// prompt one (audit sink spec §3.1). The shipping phase is `afterLock` for
	// the reason egress's is — it talks to operator-supplied storage, and the
	// lock's transaction must not be held across the network.
	{
		name: 'auditsink:batch',
		everyMs: 60_000,
		run: runAuditSinkBatch,
		afterLock: runAuditSinkShip
	},
	// Agents' tokens with the sessions: the same kind of dead weight, on the same
	// clock, and not worth a timer of their own.
	{
		name: 'sessions:cleanup',
		everyMs: 60 * 60 * 1000,
		run: async (db) => {
			await cleanupExpiredSessions(db);
			await sweepOAuthTokens(db);
		}
	},
	// Fifteen minutes: an agent's request lapses after 24 hours, and the
	// console already hides one past its expiry, so this only records the lapse
	// (operations spec §Agent modes) and needs no precision.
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
		run: (db) => sweepUnverifiedRequests(db, getConfig().magicLinkTtlMinutes)
	},
	// Six hours: the window is measured in days, and a reminder is stamped once
	// per grant, so a tick that finds nothing costs one indexed query.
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
				dueDays: await acceptanceDueDays(db, config.ndaAcceptanceDueDays),
				locales: config.locales,
				baseUrl: config.baseUrl,
				linkTtlMinutes: config.magicLinkTtlMinutes
			});
		}
	},
	{
		name: 'retention:sweep',
		everyMs: 6 * 60 * 60 * 1000,
		run: async (db) => {
			// A day, not an hour: no limiter here uses a window longer than an
			// hour, and deleting a counter can only forgive, never deny.
			await sweepRateLimits(db, { olderThanHours: 24 });
			await redactDeliveredMail(db, { retentionDays: getConfig().mailRetentionDays });
			// Whether or not a mail server is configured: a question nobody has
			// received in seven days is withdrawn rather than sent late.
			await expireUnsentQuestions(db);
			// A row whose confirmation token has expired can never become
			// confirmed, so it holds an address nobody proved they control.
			// Folded in here rather than becoming a seventh timer (spec §8).
			await sweepUnconfirmedSubscriptions(db);
			// Terminal deliveries older than 30 days, folded in for the reason the
			// subscription sweep was: the interval is right and a tick that finds
			// nothing costs one indexed query (event egress spec §5.6).
			await sweepEventDeliveries(db, { retentionDays: 30 });
			// Agents' clients that were asked about and never consented to, folded
			// in likewise: with agents off the table is empty.
			await sweepUnusedClients(db);
		}
	},
	// Daily: an object no row names costs only space, and the sweep lists the
	// whole store. Under the lock like the rest, so two replicas never list and
	// delete at once; it deletes a bounded number per run.
	{
		name: 'storage:sweep',
		everyMs: 24 * 60 * 60 * 1000,
		run: async (db) => {
			await sweepStorage(db, getStorage());
		}
	},
	{
		// Fifteen minutes rather than an hour or a day (P4.14): a lone post
		// reaches subscribers promptly enough that nobody asks for an immediate
		// mode, while a burst published together still coalesces into one mail by
		// itself. The interval IS the digest window, in one operator-visible
		// place rather than as a per-subscriber preference.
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

/**
 * Held on `globalThis`, like the database pool (`db/instance.ts`). The dev
 * server runs `init` again after a server reload, against a fresh evaluation of
 * this module: a module-level array started out empty each time, so its guard
 * never saw the running set and every reload stacked another full set of
 * timers running the old code beside the new. One array per process lets a
 * later start stop the earlier set. In production `init` runs once and this
 * changes nothing.
 */
const TIMERS = Symbol.for('trust-center.jobs.timers');
const holder = globalThis as typeof globalThis & { [TIMERS]?: NodeJS.Timeout[] };
const timers = (holder[TIMERS] ??= []);

/**
 * The longest a job waits for its first tick. Without it a job's first run is
 * one whole interval after start, so a deployment restarted more often than
 * daily would never run `storage:sweep`. Every job is safe to run early and
 * twice: each is idempotent, and the advisory lock keeps replicas apart.
 */
const FIRST_TICK_MAX_MS = 60_000;

/**
 * One timer per job, each tick guarded by the advisory lock so more than one
 * replica is safe. The first tick comes after the job's interval or a minute,
 * whichever is shorter, and the interval starts from it, so a short job keeps
 * its schedule. `unref()` keeps these timers from holding the process open,
 * which otherwise makes a container refuse to stop.
 *
 * A second start replaces the running set rather than adding to it, so the
 * timers that run are always the latest evaluation's.
 */
export function startJobRunner(): void {
	stopJobRunner();

	for (const job of JOBS) {
		const tick = () => {
			void runJob(getDb(), job.name, () => job.run(getDb()))
				.then((result) => (result.ran && job.afterLock ? job.afterLock(getDb()) : undefined))
				.catch((cause) => {
					console.error(
						JSON.stringify({
							level: 'error',
							job: job.name,
							message: cause instanceof Error ? cause.message : String(cause)
						})
					);
				});
		};

		const first = setTimeout(
			() => {
				tick();
				const timer = setInterval(tick, job.everyMs);
				timer.unref();
				timers.push(timer);
			},
			Math.min(job.everyMs, FIRST_TICK_MAX_MS)
		);

		first.unref();
		timers.push(first);
	}
}

export function stopJobRunner(): void {
	for (const timer of timers) clearInterval(timer);
	timers.length = 0;
}
