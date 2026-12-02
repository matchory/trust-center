import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

/**
 * Fails with every violation spelled out — rule, impact, and for each node the
 * selector and axe's own failure summary — because a CI log is all that a
 * failing run leaves behind, and "1 violation" cannot be acted on.
 */
export async function expectAccessible(page: Page): Promise<void> {
	// Contrast is measured on the face that will be drawn; a fallback face still
	// loading has different metrics and, for a light weight, different results.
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
