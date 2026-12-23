<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';

	let { email }: { email: string } = $props();

	const MARK = '\u0001';
	let [before, after] = $derived(m.portal_access_nothing_contact({ email: MARK }).split(MARK));
</script>

{before}<a href="mailto:{email}" class="p-link">{email}</a>{after}
