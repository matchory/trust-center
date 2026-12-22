<script lang="ts" module>
	// Shared, so only the button pressed last says that it copied.
	let copied = $state<string | null>(null);
</script>

<script lang="ts">
	import Button from '#lib/components/ui/Button.svelte';
	import { m } from '#lib/paraglide/messages.js';

	let { text, 'data-testid': testId }: { text: string; 'data-testid'?: string } = $props();

	const id = $props.id();

	async function copy() {
		await navigator.clipboard.writeText(text);
		copied = id;
	}
</script>

<Button size="sm" variant="secondary" type="button" data-testid={testId} onclick={copy}>
	{copied === id ? m.admin_token_copied() : m.admin_token_copy()}
</Button>
