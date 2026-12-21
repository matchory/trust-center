<script lang="ts">
	import { beforeNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount, tick, untrack } from 'svelte';
	import { changedNames, snapshotOf, type FormSnapshot } from '#lib/admin/dirty.ts';
	import { submitGuard } from '#lib/admin/submit-guard.svelte.ts';
	import Button from '#lib/components/ui/Button.svelte';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * The editor's one save (spec "The editor"): what changed since the page
	 * loaded or last saved, a discard, and a save that names its effect.
	 *
	 * The form is found by id, not passed as an element. The save button has to
	 * carry `form="<id>"` in the server's HTML, or without JavaScript it would
	 * submit nothing, and an id also survives the discard's remount of the form.
	 *
	 * **The page form must submit through `guardSubmit` or `guarded(...)`.** The
	 * bar learns that a save succeeded from `submitGuard`, which is released only
	 * once the reloaded data is in the inputs; a form that bypasses it is never
	 * re-read after a save, and the bar keeps showing changes that are saved.
	 */
	let {
		formId,
		fieldLabels,
		saveLabel,
		ondiscard,
		dirty = $bindable(false)
	}: {
		formId: string;
		/** Input name → what the bar calls it; a name without one is shown as is. */
		fieldLabels: Record<string, string>;
		saveLabel: string;
		/** Puts the inputs back to the loaded values; the bar re-reads them after. */
		ondiscard: () => void;
		dirty?: boolean;
	} = $props();

	let mounted = $state(false);
	let snapshot: FormSnapshot = new Map();
	let changed = $state<string[]>([]);
	// Whether this form's own submit is in flight, for re-reading the form once
	// it has succeeded.
	let saving = $state(false);

	// Read through `FormData`, which includes the inputs outside the form element
	// that join it by `form="<id>"` (the rail's address).
	function read(): FormSnapshot {
		const form = document.getElementById(formId);
		return form instanceof HTMLFormElement ? snapshotOf(new FormData(form)) : new Map();
	}

	function setChanged(names: string[]) {
		changed = names;
		dirty = names.length > 0;
	}

	function resnapshot() {
		snapshot = read();
		setChanged([]);
	}

	// After the first flush, not at mount: an input a component draws only once
	// it has mounted (the evidence picker's, which `<noscript>` stands in for
	// without JavaScript) is not in the DOM yet when this runs, and would later
	// read as a change nobody made.
	onMount(() => {
		void tick().then(() => {
			resnapshot();
			mounted = true;
		});
	});

	// A successful save is the new baseline, read once the reloaded data is in
	// the inputs. `submitGuard` is what knows when that is: it is released only
	// after `update()` has finished, and every console form is guarded.
	$effect(() => {
		const busy = submitGuard.busy;
		const pressed = submitGuard.pressed as HTMLButtonElement | null;
		untrack(() => {
			if (busy) {
				saving = pressed?.form?.id === formId;
				return;
			}
			if (!saving) return;
			saving = false;
			if (page.status < 400) void tick().then(resnapshot);
		});
	});

	const labels = $derived([...new Set(changed.map((name) => fieldLabels[name] ?? name))]);
	const summary = $derived(
		m.admin_save_bar_changes({ count: labels.length, names: labels.join(', ') })
	);

	async function discard(event: MouseEvent) {
		// Without JavaScript the button is a native reset, which puts back what the
		// server rendered. With it, the editor remounts its inputs from the page's
		// data instead: a reset restores defaults, and after a save those are the
		// values from before it.
		event.preventDefault();
		ondiscard();
		await tick();
		resnapshot();
	}

	// 'leave' (closing the tab, an external link) is the browser's own prompt,
	// asked for by `beforeunload` below; a `confirm()` there is not shown.
	// A navigation while any guarded submit is in flight is that submit's
	// redirect (the create page's save, the rail's delete), which the person
	// asked for, and a delete has already had its own confirmation: asking
	// again would be a second question about the same click.
	beforeNavigate(({ cancel, type }) => {
		if (type === 'leave' || submitGuard.busy || !dirty) return;
		if (!confirm(m.admin_leave_unsaved())) cancel();
	});

	function beforeunload(event: BeforeUnloadEvent) {
		if (!dirty || submitGuard.busy) return;
		event.preventDefault();
		event.returnValue = '';
	}
</script>

<svelte:window onbeforeunload={beforeunload} />
<!-- On the document rather than the form: an input that joins the form by its
     `form` attribute sends its events up its own ancestors, not the form's. -->
<svelte:document
	oninput={() => setChanged(changedNames(snapshot, read()))}
	onchange={() => setChanged(changedNames(snapshot, read()))}
/>

<!-- Outside the bar and always in the page: a live region announces changes to
     its content, and one inserted together with its text is often not read. -->
<p class="sr-only" aria-live="polite">{mounted && changed.length > 0 ? summary : ''}</p>

<!-- Always there without JavaScript, where nothing can tell whether anything
     changed; hidden with it until something has. -->
{#if !mounted || changed.length > 0}
	<div
		data-testid="save-bar"
		class="sticky bottom-0 z-10 mt-6 flex flex-wrap items-center gap-3 rounded-xl border border-line bg-panel px-5 py-3 shadow-lg"
	>
		{#if mounted}
			<span class="size-2 shrink-0 rounded-full bg-warn" aria-hidden="true"></span>
			<p data-testid="save-bar-changes" class="text-sm text-ink">{summary}</p>
		{/if}

		<!-- Which names changed, for the server to run only the operations they
		     belong to. `_`-prefixed, so the snapshot never counts them. Absent
		     without JavaScript, which the server reads as "everything". -->
		{#each changed as name (name)}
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
