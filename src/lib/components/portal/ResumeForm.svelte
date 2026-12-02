<script lang="ts">
	import { CircleAlert } from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import Button from '$lib/components/ui/Button.svelte';
	import { m } from '$lib/paraglide/messages.js';
	import PortalField from './PortalField.svelte';
	import { PORTAL_INPUT_CLASS } from './styles';

	let {
		refusedField,
		class: className = ''
	}: {
		/** The `resumeField` of a refused submission: `email` or `throttled`. */
		refusedField: string | null;
		class?: string;
	} = $props();

	const id = $props.id();
</script>

<!-- `id="resume"` is what "Email me a new link" points at, so the form is
     reached by an in-page anchor and needs no script to open. The action
     carries the same fragment: without script the response lands back on the
     form, where a refusal is shown. -->
<section
	id="resume"
	aria-labelledby="{id}-title"
	class="grid scroll-mt-8 gap-4{className ? ` ${className}` : ''}"
>
	<div>
		<h2 id="{id}-title" class="p-group">{m.portal_request_resume_title()}</h2>
		<p class="mt-1 max-w-[62ch] p-small text-ink-muted">{m.portal_request_resume_intro()}</p>
	</div>

	<form method="POST" action="?/resume#resume" use:enhance class="grid max-w-[420px] gap-4">
		<PortalField
			label={m.resume_email()}
			error={refusedField === 'email' ? m.resume_error_email() : null}
		>
			{#snippet children({ id: fieldId, describedBy, invalid })}
				<input
					id={fieldId}
					name="email"
					type="email"
					required
					autocomplete="email"
					aria-describedby={describedBy}
					aria-invalid={invalid ? 'true' : undefined}
					data-testid="resume-email"
					class={PORTAL_INPUT_CLASS}
				/>
			{/snippet}
		</PortalField>

		{#if refusedField === 'throttled'}
			<p data-testid="resume-throttled" class="flex items-center gap-1.5 p-small text-danger">
				<CircleAlert size={15} class="shrink-0" aria-hidden="true" />
				{m.resume_error_throttled()}
			</p>
		{/if}

		<div>
			<Button type="submit" variant="secondary" data-testid="resume-send">{m.resume_send()}</Button>
		</div>
	</form>
</section>
