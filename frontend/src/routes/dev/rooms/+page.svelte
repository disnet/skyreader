<script lang="ts">
  // Harness for the pieces of a shared collection's page that stand alone.
  import RoomCombo, { type ComboRow } from '$lib/components/rooms/RoomCombo.svelte';
  import Faces from '$lib/components/shelf/Faces.svelte';
  import Showcase from '../_harness/Showcase.svelte';
  import Case from '../_harness/Case.svelte';

  const PEOPLE = ['Priya', 'Tomas', 'Lena', 'Omar'].map((name) => ({
    did: `did:plc:${name}`,
    handle: `${name.toLowerCase()}.example`,
    displayName: name,
  }));

  // --- RoomCombo -----------------------------------------------------------
  // The two shapes it takes. Click into a field to raise its panel.
  const OPEN_ROWS: ComboRow[] = [
    {
      key: 'a',
      icon: 'semble',
      title: 'Tools for Thought',
      meta: 'Semble · Notation, memory, and the machines that hold them',
    },
    { key: 'b', icon: 'semble', title: 'The Open Web', meta: 'Semble', note: 'On your Shelf' },
    { key: 'c', icon: 'margin', title: 'Close reading', meta: 'Margin' },
  ];

  const ADD_ROWS: ComboRow[] = [
    { key: 'x', icon: 'link', title: 'Add this link', meta: 'example.com/an-essay' },
    { key: 'y', icon: 'bookmark', title: 'The Garden and the Stream', meta: 'hapgood.us' },
    {
      key: 'z',
      icon: 'bookmark',
      title: 'As We May Think',
      meta: 'theatlantic.com',
      note: 'Already here',
      disabled: true,
    },
  ];

  let openQuery = $state('');
  let addQuery = $state('');
</script>

<Showcase
  title="Shared collections"
  description="The search-and-pick field, to open a collection and to add to one, and the faces of who reads along."
>
  <Case name="Faces" note="A letter where there's no picture. Three on a pile, five on its page.">
    <Faces people={PEOPLE} />
    <Faces people={PEOPLE} max={5} size="1.75rem" />
  </Case>

  <Case
    name="Combo — opening one"
    note="Trailing action button. Click the field to raise the panel."
    minHeight="20rem"
    pad
  >
    <RoomCombo
      bind:value={openQuery}
      placeholder="Paste a Semble or Margin collection link, or pick one of your collections"
      icon="search"
      idPrefix="harness-open"
      rows={OPEN_ROWS}
      hint="2 more. Keep typing to narrow."
      action={{ label: 'Open', busyLabel: 'Opening…' }}
      onChoose={() => {}}
    />
  </Case>

  <Case
    name="Combo — adding to one"
    note="Same field and panel, no action button: choosing a row IS the action."
    minHeight="20rem"
    pad
  >
    <RoomCombo
      bind:value={addQuery}
      placeholder="Add an article: paste a link, or search your saves"
      icon="plus"
      idPrefix="harness-add"
      rows={ADD_ROWS}
      busyLabel="Adding…"
      onChoose={() => {}}
    />
  </Case>
</Showcase>
