<script lang="ts">
	/**
	 * A6's and A7's dashed replacement target.
	 *
	 * A drop target **around** the caller's own `<input type="file">` rather
	 * than instead of it: with no JavaScript the input is still there and still
	 * works, which is why neither call site's test id had to move. The handlers
	 * only assign what was dropped to the input the form already posts.
	 *
	 * The caller keeps the input — its `name`, `accept`, `required` and test id
	 * are the form's business — and this owns the three handlers, the highlight
	 * and the flag that drives it. That flag was a page-level `$state` in both
	 * copies of this before phase 6, once per locale on the document editor and
	 * once on branding.
	 */
	let { class: className = '', children }: { class?: string; children: import('svelte').Snippet } =
		$props();

	let over = $state(false);
</script>

<label
	class="grid gap-1 rounded-lg border border-dashed px-4 py-5 text-sm
		{over ? 'border-accent bg-accent-surface' : 'border-line'}{className ? ` ${className}` : ''}"
	ondragover={(event) => {
		event.preventDefault();
		over = true;
	}}
	ondragleave={() => (over = false)}
	ondrop={(event) => {
		event.preventDefault();
		over = false;
		const input = event.currentTarget.querySelector('input[type=file]');
		if (input instanceof HTMLInputElement && event.dataTransfer) {
			input.files = event.dataTransfer.files;
			// Assigning `files` fires nothing, so a caller listening for the
			// choice (a preview) would miss a dropped file.
			input.dispatchEvent(new Event('change', { bubbles: true }));
		}
	}}
>
	{@render children()}
</label>
