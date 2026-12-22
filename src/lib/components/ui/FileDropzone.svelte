<script lang="ts">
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
		if (input instanceof HTMLInputElement && event.dataTransfer)
			input.files = event.dataTransfer.files;
	}}
>
	{@render children()}
</label>
