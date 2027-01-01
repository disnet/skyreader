/**
 * Whether the app-wide RefreshProgressBar stands down on a phone. The reader's bar
 * claims it: a refresh behind an open article is not the reader's business.
 *
 * A count rather than a flag, so two bars overlapping mid-transition can't have
 * one's release cancel the other's claim.
 */
import { untrack } from 'svelte';

function createBottomRailStore() {
  let claims = $state(0);

  // `claims += 1` reads `claims` as well as writing it, and claims are made from
  // inside `$effect`. Without `untrack` the read makes the effect a dependency of
  // the count it just changed, so it re-runs, releases, re-claims — an update
  // loop that Svelte kills with `effect_update_depth_exceeded`, taking the rest
  // of the component's effects (its click handlers included) down with it.
  const bump = (n: number) =>
    untrack(() => {
      claims += n;
    });

  return {
    /** True while some bottom bar is swallowing refresh state. */
    get claimed() {
      return claims > 0;
    },
    /** Claim the indicator. Returns the release function — hand it straight to `$effect`. */
    claim() {
      bump(1);
      return () => bump(-1);
    },
  };
}

export const bottomRail = createBottomRailStore();
