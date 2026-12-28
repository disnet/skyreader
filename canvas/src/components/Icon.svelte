<script lang="ts" module>
  // Simple stroked 24×24 icons, drawn by hand to avoid an icon dependency.
  const PATHS = {
    search: 'M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14z M20 20l-4-4',
    library: 'M4 5h4v14H4z M10 5h4v14h-4z M16.5 5.5l3.8 1l-3.4 13l-3.9-1',
    note: 'M5 4h14v11l-5 5H5z M14 20v-5h5',
    plus: 'M12 5v14 M5 12h14',
    minus: 'M5 12h14',
    fit: 'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5',
    chevron: 'M6 9l6 6l6-6',
    lock: 'M6 11h12v9H6z M8.5 11V8a3.5 3.5 0 0 1 7 0v3',
    globe: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M3 12h18 M12 3c3 3.5 3 14.5 0 18 M12 3c-3 3.5-3 14.5 0 18',
    people: 'M9 11a3.5 3.5 0 1 0 0-7a3.5 3.5 0 1 0 0 7z M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6 M16 4.3a3.5 3.5 0 0 1 0 6.4 M18 14.4c2.1 0.8 3.5 2.9 3.5 5.6',
    trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13',
    close: 'M6 6l12 12 M18 6L6 18',
    refresh: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3 M19.5 4.5v4.5H15',
    more: 'M6 12h.01 M12 12h.01 M18 12h.01',
    front: 'M8 8h12v12H8z M4 16V4h12',
    back: 'M4 4h12v12H4z M20 8v12H8',
    canvas: 'M4 4h16v16H4z M4 10h16 M10 10v10',
    logout: 'M10 4H5v16h5 M14 8l4 4l-4 4 M18 12H9',
    check: 'M5 12l5 5l9-10',
    alert: 'M12 4l9 16H3z M12 10v4 M12 17v.5',
    link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1 M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
    pointer: 'M5 3l14 7l-6 2l-2 6z',
    bluesky: 'M6 5c2.5 1.8 5 5.2 6 7c1-1.8 3.5-5.2 6-7c1.8-1.3 3-.6 3 1.5c0 .9-.4 4.6-.7 5.3c-.9 2.6-3.7 3.2-6.2 2.8c4.3.7 4.6 3.4 2.5 5.4c-2.8 2.6-4.1-.6-4.4-1.5c-.3-.8-.2-1-.2-.4c0-.6.1-.4-.2.4c-.3.9-1.6 4.1-4.4 1.5c-2.1-2-1.8-4.7 2.5-5.4c-2.5.4-5.3-.2-6.2-2.8C3.4 11.1 3 7.4 3 6.5C3 4.4 4.2 3.7 6 5z',
    semble: 'M5 5h6v6H5z M13 5h6v6h-6z M5 13h6v6H5z M13 13h6v6h-6z',
    backlinks: 'M14 4h5v16h-5 M4 12h11 M11 8l4 4l-4 4',
    skyreader: 'M4 5c3 0 6 1 8 3c2-2 5-3 8-3v13c-3 0-6 1-8 3c-2-2-5-3-8-3z M12 8v13',
    highlight: 'M4 20h16 M7 16l2-6l6-6l3 3l-6 6z',
    inbox: 'M4 13l2.5-8h11l2.5 8v6H4z M4 13h5l1 2h4l1-2h5',
    heart: 'M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z',
    group: 'M4 7V4h3 M17 4h3v3 M20 17v3h-3 M7 20H4v-3 M8 9h8 M8 13h5',
    ungroup: 'M4 7V4h3 M17 4h3v3 M20 17v3h-3 M7 20H4v-3 M9 9l6 6 M15 9l-6 6',
    tidy: 'M4 5h7v6H4z M14 5h6v6h-6z M4 14h7v5H4z M14 16.5h6',
    undo: 'M9 14L4 9l5-5 M4 9h10a6 6 0 0 1 0 12h-3',
    redo: 'M15 14l5-5l-5-5 M20 9H10a6 6 0 0 0 0 12h3',
    article: 'M6 3h9l4 4v14H6z M9 11h7 M9 15h7 M9 7h3',
    outline: 'M4 6h1.5 M8.5 6H20 M8 12h1.5 M12.5 12H20 M8 18h1.5 M12.5 18H20',
    popfeed: 'M12 3.5l2.6 5.3l5.9.9l-4.3 4.1l1 5.8L12 16.9l-5.2 2.7l1-5.8l-4.3-4.1l5.9-.9z',
    book: 'M5 4h10a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z M5 17a3 3 0 0 1 3-3h10 M9 8h5',
    copy: 'M9 9h11v11H9z M5 15H4V4h11v1',
    calendar: 'M4 6h16v14H4z M4 10h16 M8 3v4 M16 3v4',
    tangled: 'M6 3v12 M6 15a3 3 0 1 0 0 6a3 3 0 0 0 0-6z M18 3a3 3 0 1 0 0 6a3 3 0 0 0 0-6z M18 9c0 5-6 4-12 7',
    skyboard: 'M4 4h4.5v16H4z M9.75 4h4.5v9h-4.5z M15.5 4H20v12.5h-4.5z',
    lichen: 'M12 21V10 M12 16c-3.5 0-5.5-2-5.5-5 M12 13c3 0 5-1.5 5-4.5 M12 10a3 3 0 1 0 0-6a3 3 0 0 0 0 6z M6.5 11a2.5 2.5 0 1 0 0-5a2.5 2.5 0 0 0 0 5z M17.5 8.5a2.5 2.5 0 1 0 0-5a2.5 2.5 0 0 0 0 5z',
    bookmark: 'M6.5 4h11v16l-5.5-4.5L6.5 20z',
    tag: 'M4 4h8l8.5 8.5l-8 8L4 12z M8 8h.01',
    curve: 'M4 19c0-9 16-5 16-14',
    connect: 'M6 9a3 3 0 1 0 0 6a3 3 0 0 0 0-6z M9 12h10 M15.5 8.5L19 12l-3.5 3.5',
    straight: 'M4 19L20 5',
    person: 'M12 12a4 4 0 1 0 0-8a4 4 0 1 0 0 8z M4.5 20.5c0-4 3.4-6.5 7.5-6.5s7.5 2.5 7.5 6.5',
    bell: 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z M10 20.5a2.2 2.2 0 0 0 4 0',
    filter: 'M4 6h16 M7 12h10 M10 18h4',
    hide: 'M3 12s3.5-6 9-6c1.6 0 3 .5 4.2 1.2 M21 12s-3.5 6-9 6c-1.6 0-3-.5-4.2-1.2 M9.9 14.1a3 3 0 0 1 4.2-4.2 M4 20L20 4',
  } as const;
  export type IconName = keyof typeof PATHS;
  /** The same icons for DOM built outside Svelte (mention chips). */
  export const ICON_PATHS: Record<IconName, string> = PATHS;
</script>

<script lang="ts">
  let { name, size = 18 }: { name: IconName; size?: number } = $props();
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.8"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"><path d={PATHS[name]} /></svg
>

<style>
  svg {
    display: block;
    flex: none;
  }
</style>
