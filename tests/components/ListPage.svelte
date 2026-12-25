<script lang="ts">
	import DataTable from '#lib/components/admin/DataTable.svelte';

	interface Row {
		id: string;
		name: string;
		size?: number;
		broken?: boolean;
	}

	let { data }: { data: { rows: Row[] } } = $props();
</script>

{#snippet name(row: Row)}{row.name}{/snippet}
{#snippet size(row: Row)}{row.size ?? '—'}{/snippet}

<DataTable
	rows={data.rows}
	columns={[
		{ key: 'name', header: 'Name', cell: name, sortValue: (row) => row.name },
		{ key: 'size', header: 'Size', cell: size, sortValue: (row) => row.size },
		{ key: 'note', header: 'Note' }
	]}
	testIdPrefix="item"
	searchText={(row) => row.name}
	hasProblem={(row) => row.broken === true}
	actions={(row) => [
		{ label: 'Open', href: '/en/elsewhere', testId: `open-${row.id}`, context: row.name },
		{
			label: 'Archive',
			action: '?/archive',
			fields: { id: row.id },
			testId: `archive-${row.id}`
		},
		{
			label: 'Delete',
			action: '?/delete',
			fields: { id: row.id },
			tone: 'danger',
			confirm: `Delete ${row.name} for good?`,
			testId: `delete-${row.id}`
		}
	]}
>
	{#snippet expand(row)}More about {row.name}{/snippet}
	{#snippet problem(row)}{row.name} is broken{/snippet}
	{#snippet empty()}<p>There is nothing yet.</p>{/snippet}
</DataTable>
