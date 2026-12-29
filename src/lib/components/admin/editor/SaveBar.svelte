<script lang="ts">
	import type { SubmitFunction } from '$app/forms';
	import { beforeNavigate, refreshAll } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount, tick, untrack } from 'svelte';
	import { announcer } from '#lib/admin/announcer.svelte.ts';
	import { editorForm } from '#lib/admin/editor-form.svelte.ts';
	import { guarded, submitGuard } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import { hydration } from '#lib/hydration.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		formId,
		version = null,
		fieldLabels,
		saveLabel,
		question = null,
		ondiscard,
		focusHeading
	}: {
		formId: string;
		version?: Date | null;
		fieldLabels: Record<string, string>;
		saveLabel: string;
		/** Asked before a save. */
		question?: string | null;
		ondiscard: () => void;
		focusHeading: () => void;
	} = $props();

	const SIGN_IN = '/auth/sso/login';

	type Settle = Exclude<Awaited<ReturnType<SubmitFunction>>, void>;

	const editor = editorForm();
	let focused: HTMLElement | null = null;

	onMount(() => editor.open());

	// An action beside the form (publishing, an upload) reloads the page with a new version. What it
	// changed is saved; what somebody changed in the form is not.
	let loaded = untrack(() => version?.getTime());
	$effect(() => {
		const next = version?.getTime();
		if (next === loaded) return;
		loaded = next;
		if (editor.saving) return;
		void tick().then(() => {
			if (editor.element && editor.reloaded() && editor.dirty) editor.problem = 'overtaken';
		});
	});

	export const submit = guarded(({ formData, formElement: form, cancel }) => {
		if (question && !confirm(question)) return cancel();

		editor.posting(formData);

		return async (answer) => {
			try {
				await answered(answer);
			} finally {
				editor.answered();
			}
		};

		async function answered({ result, update }: Parameters<Settle>[0]) {
			// Whoever left was asked. An update would take them back.
			if (!form.isConnected) return refreshAll();
			// The error page would replace the editor and all that was typed.
			if (result.type === 'error' && (result.status ?? result.error.status) >= 500) {
				editor.problem = 'unanswered';
				return;
			}
			if (result.type === 'redirect' && result.location.startsWith(SIGN_IN)) {
				editor.problem = 'signed-out';
				return;
			}
			if (result.type === 'success') editor.stored();
			// A reset would blank every field the save did not change, and the next save would store that.
			await update({ reset: false });
			if (result.type !== 'success') return;

			await tick();
			announcer.say(m.admin_saved());
			if (!form.isConnected) return;
			editor.reloaded();
			await tick();
			// SvelteKit takes the focus from whoever went on typing, and the bar goes with its button.
			if (document.activeElement !== document.body) return;
			if (focused?.isConnected) focused.focus({ preventScroll: true });
			else focusHeading();
		}
	});

	function onfocusin({ target }: FocusEvent) {
		if (target instanceof HTMLElement && target !== document.body) focused = target;
	}

	const labels = $derived([...new Set(editor.changed.map((name) => fieldLabels[name] ?? name))]);
	const summary = $derived(
		m.admin_save_bar_changes({ count: labels.length, names: labels.join(', ') })
	);

	async function discard(event: MouseEvent) {
		// A native reset would, after a save, restore the values from before it.
		event.preventDefault();
		if (submitGuard.busy) return;
		ondiscard();
		await tick();
		focusHeading();
		editor.open();
		announcer.say(m.admin_discarded());
	}

	// `beforeunload` handles 'leave'; during a submit, any other navigation is its own redirect.
	beforeNavigate(({ cancel, type }) => {
		const chosen = type === 'link' || type === 'popstate';
		if (type === 'leave' || (submitGuard.busy && !chosen) || !(editor.saving || editor.dirty))
			return;
		if (!confirm(editor.saving ? m.admin_leave_saving() : m.admin_leave_unsaved())) cancel();
	});

	function beforeunload(event: BeforeUnloadEvent) {
		if (!editor.saving && !editor.dirty) return;
		event.preventDefault();
		event.returnValue = '';
	}
</script>

<svelte:window onbeforeunload={beforeunload} />
<!-- On the document: an input joined by its `form` attribute does not bubble through the
     form. Not `change`: after a reload wrote to a field, it comes with the old value. -->
<svelte:document oninput={() => editor.read()} {onfocusin} />

<p class="sr-only" aria-live="polite">{hydration.done && editor.dirty ? summary : ''}</p>

<!-- Drawn without JavaScript, where nothing can tell whether anything changed. -->
{#if !hydration.done || editor.dirty || editor.problem}
	<div
		data-testid="save-bar"
		class="sticky bottom-0 z-10 mt-6 flex flex-wrap items-center gap-3 rounded-xl border border-line bg-panel px-5 py-3 shadow-lg
			{hydration.done ? '' : 'script-waiting'}"
	>
		{#if hydration.done}
			<span class="size-2 shrink-0 rounded-full bg-warn" aria-hidden="true"></span>
			<div class="min-w-0 flex-1 basis-60 text-sm">
				{#if editor.dirty}
					<p data-testid="save-bar-changes" class="text-ink">{summary}</p>
				{/if}
				{#if editor.problem === 'unanswered'}
					<p data-testid="save-bar-unanswered" role="alert" class="mt-1 text-danger">
						{m.admin_save_unanswered()}
					</p>
				{:else if editor.problem === 'signed-out'}
					<p data-testid="save-bar-signed-out" role="alert" class="mt-1 text-danger">
						{m.admin_save_signed_out()}
						<a
							href="{SIGN_IN}?returnTo={encodeURIComponent(page.url.pathname)}"
							target="_blank"
							data-testid="save-bar-sign-in"
							class="underline underline-offset-4"
						>
							{m.admin_save_sign_in()}
						</a>
					</p>
				{:else if editor.problem === 'overtaken'}
					<p data-testid="save-bar-overtaken" role="alert" class="mt-1 text-warn">
						{m.admin_save_overtaken()}
					</p>
				{/if}
			</div>
		{/if}

		<!-- Absent without JavaScript, which the server reads as "everything". -->
		{#each editor.changed as name (name)}
			<input type="hidden" name="_changed" value={name} form={formId} />
		{/each}

		<div class="ml-auto flex items-center gap-2">
			<Button
				type="reset"
				form={formId}
				variant="ghost"
				data-testid="save-bar-discard"
				onclick={discard}
			>
				{m.admin_discard()}
			</Button>
			<Button type="submit" form={formId} variant="primary" data-testid="save-bar-save">
				{saveLabel}
			</Button>
		</div>
	</div>
{/if}
