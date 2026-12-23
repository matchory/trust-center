<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';

	let { contactEmail }: { contactEmail: string | null } = $props();

	const MARK = '\u0001';
	let contact = $derived(
		m.portal_mail_off_contact({ email: MARK }).split(MARK) as [string, string]
	);
</script>

<p data-testid="mail-off" role="note" class="max-w-[62ch] p-small text-ink-muted">
	{m.portal_mail_off()}
	{#if contactEmail}
		{contact[0]}<a href="mailto:{contactEmail}" class="p-link">{contactEmail}</a>{contact[1]}
	{/if}
</p>
