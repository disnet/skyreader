import { auth } from '$lib/stores/auth.svelte';
import {
  blockedSaveAction,
  extensionCanHelp,
  type SaveFetchFailure,
} from '$lib/utils/saveAnywhere';

interface WayThrough {
  label: string;
  href: string;
  /** The sentence that goes with it. */
  hint?: string;
}

/** What a plan limit's message offers. A Supporter at their own limit has nothing to buy. */
export function supporterAction(): WayThrough | undefined {
  if (auth.user?.tier === 'supporter') return undefined;
  return { label: 'Become a Supporter', href: '/supporter' };
}

/** The way through for a save that kept only the link, where there is one. */
export function failedSaveAction(reason: SaveFetchFailure): WayThrough | undefined {
  if (extensionCanHelp(reason)) return blockedSaveAction();
  return reason === 'pdfUpgrade' || reason === 'epubUpgrade' ? supporterAction() : undefined;
}
