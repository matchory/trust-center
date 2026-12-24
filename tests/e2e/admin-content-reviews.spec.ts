import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { createDb } from '../../src/lib/server/db';
import {
	certification,
	control,
	controlGroup,
	controlTranslation,
	document,
	documentCategory,
	documentTranslation,
	subprocessor
} from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';
import { seedDocument } from '../setup/fixtures';
import { expect, test } from './fixtures';

const KINDS = ['certification', 'document', 'control', 'subprocessor'] as const;

async function seed(kind: (typeof KINDS)[number]) {
	const { db, close } = createDb(process.env.DATABASE_URL!);
	const slug = `rev-${randomUUID().slice(0, 8)}`;
	const name = `Review ${slug}`;
	let id: string;
	let drop: () => Promise<unknown>;

	if (kind === 'certification') {
		const [row] = await db
			.insert(certification)
			.values({ slug, framework: name, published: true })
			.returning();
		id = row!.id;
		drop = () => db.delete(certification).where(eq(certification.id, id));
	} else if (kind === 'document') {
		id = await seedDocument(db, { slug, tier: 'request', file: false });
		await db.insert(documentTranslation).values({ documentId: id, locale: 'en', title: name });
		drop = async () => {
			await db.delete(document).where(eq(document.id, id));
			await db.delete(documentCategory).where(eq(documentCategory.slug, `cat-${slug}`));
		};
	} else if (kind === 'control') {
		const [group] = await db.insert(controlGroup).values({ slug }).returning();
		const [row] = await db
			.insert(control)
			.values({ slug, groupId: group!.id, status: 'implemented', published: true })
			.returning();
		id = row!.id;
		await db.insert(controlTranslation).values({ controlId: id, locale: 'en', title: name });
		drop = async () => {
			await db.delete(control).where(eq(control.id, id));
			await db.delete(controlGroup).where(eq(controlGroup.id, group!.id));
		};
	} else {
		const [row] = await db
			.insert(subprocessor)
			.values({ slug, name, legalEntity: name, country: 'DE', region: 'EU', published: true })
			.returning();
		id = row!.id;
		drop = () => db.delete(subprocessor).where(eq(subprocessor.id, id));
	}
	return {
		id,
		name,
		async close() {
			try {
				await drop();
			} finally {
				await close();
			}
		}
	};
}

for (const kind of KINDS) {
	test(`a ${kind} with a review interval is listed until it is marked reviewed`, async ({
		page
	}) => {
		const item = await seed(kind);
		try {
			const editor = `/en/admin/${kind}s/${item.id}`;
			await signInAsAdmin(page);
			await gotoAdmin(page, editor);
			await page.getByTestId(`${kind}-owner`).selectOption({ index: 1 });
			await page.getByTestId(`${kind}-review-interval`).fill('365');
			await expect(page.getByTestId(`${kind}-mark-reviewed`)).toBeDisabled();
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId(`${kind}-review-interval`)).toHaveValue('365');

			await gotoAdmin(page, '/en/admin/attention');
			const entry = page.getByTestId(`attention-review-${item.id}`);
			await expect(entry).toContainText('not reviewed yet');
			await expect(entry).not.toContainText('Nobody');
			await entry.getByRole('link', { name: item.name }).click();

			await page.getByTestId(`${kind}-mark-reviewed`).click();
			await submitAndWait(page, `${kind}-mark-reviewed-confirm`, '?/markReviewed');
			await expect(page.getByTestId(`${kind}-review-state`)).toContainText('reviewed');
			await expect(page.getByTestId(`${kind}-review-state`)).not.toContainText('not reviewed');

			await gotoAdmin(page, '/en/admin/attention');
			await expect(page.getByTestId('attention-reviews')).toBeVisible();
			await expect(entry).toHaveCount(0);
		} finally {
			await item.close();
		}
	});
}
