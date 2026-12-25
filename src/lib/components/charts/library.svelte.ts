export type ChartParts = typeof import('./layerchart.ts');

/** The chart library, fetched by the first chart on a page and shared by all of them. */
class ChartLibrary {
	parts: ChartParts | null = $state.raw(null);
	failed = $state(false);

	async load() {
		if (this.parts) return;
		this.failed = false;
		try {
			this.parts = await import('./layerchart.ts');
		} catch {
			this.failed = true;
		}
	}
}

export const library = new ChartLibrary();
