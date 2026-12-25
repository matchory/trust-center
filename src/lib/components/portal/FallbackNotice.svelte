<script lang="ts">
	import { languageName } from '#lib/i18n/locale.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';

	let { locale }: { locale: string } = $props();

	let language = $derived(languageName(locale, getLocale()));
</script>

<span
	data-testid="fallback-notice"
	class="text-sm text-ink-muted italic"
	title={m.content_fallback_notice({ language })}
>
	{m.content_fallback_notice({ language })}
</span>
