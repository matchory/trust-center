import { integer, timestamp, uuid } from 'drizzle-orm/pg-core';
import { staffUser } from './staff';

/** Without an interval the item has no regular review. */
export const reviewColumns = () => ({
	ownerStaffId: uuid('owner_staff_id').references(() => staffUser.id, { onDelete: 'set null' }),
	reviewIntervalDays: integer('review_interval_days'),
	reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
	reviewedByStaffId: uuid('reviewed_by_staff_id').references(() => staffUser.id, {
		onDelete: 'set null'
	})
});
