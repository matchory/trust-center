<script lang="ts">
	import Notice from '#lib/components/ui/Notice.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import CopyButton from './CopyButton.svelte';

	/** The secret exists only in a native POST's answer, so `doneHref` is a real navigation that drops it. */
	let {
		title,
		secret,
		doneHref,
		testId
	}: { title: string; secret: string; doneHref: string; testId: string } = $props();
</script>

<div class="mb-6 max-w-prose">
	<Notice tone="warn" {title} data-testid={testId}>
		<div class="grid gap-2">
			<p>{m.admin_api_client_secret_shown_once()}</p>
			<code
				data-testid="{testId}-value"
				class="block rounded bg-panel-muted p-2 font-mono wrap-anywhere"
			>
				{secret}
			</code>
			<div class="flex items-center gap-3">
				<CopyButton text={secret} data-testid="{testId}-copy" />
				<a href={doneHref} data-testid="{testId}-done" class="underline underline-offset-4">
					{m.admin_token_done()}
				</a>
			</div>
		</div>
	</Notice>
</div>
