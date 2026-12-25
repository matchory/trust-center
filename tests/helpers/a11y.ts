import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { awaitCharts } from './hydration';

export async function expectAccessible(page: Page): Promise<void> {
	await awaitCharts(page);
	// Contrast depends on the face drawn; a fallback still loading gives different results.
	await page.evaluate(async () => {
		await document.fonts.ready;
	});
	const { violations } = await new AxeBuilder({ page })
		.withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
		.analyze();

	if (violations.length === 0) return;

	const report = violations
		.map((violation) => {
			const nodes = violation.nodes
				.map((node) => {
					const summary = node.failureSummary?.replace(/\n/g, '\n      ');
					return `    ${node.target.join(' ')}${summary ? `\n      ${summary}` : ''}`;
				})
				.join('\n');
			return `${violation.id} (${violation.impact ?? 'no impact'}): ${violation.help}\n${nodes}`;
		})
		.join('\n\n');

	throw new Error(`${violations.length} accessibility violation(s) on ${page.url()}\n\n${report}`);
}
