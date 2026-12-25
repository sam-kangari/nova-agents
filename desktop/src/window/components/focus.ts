// Controls carry `data-key`, so focus can be put back after the screen changes.

export function focusKey(key: string | null | undefined): boolean {
  if (!key) return false;
  const found = document.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
  if (!found || (found as HTMLButtonElement).disabled || !found.getClientRects().length) return false;
  found.focus();
  return true;
}

/** For things that show up a moment later, such as the card of a new task. */
export function focusSoon(key: string, tries = 40): void {
  setTimeout(() => {
    if (!focusKey(key) && tries > 0) focusSoon(key, tries - 1);
  }, 25);
}

export function keyOfActive(): string | null {
  return (document.activeElement as HTMLElement | null)?.dataset?.key ?? null;
}

/** True while nothing in the page has focus, for example after a button went away. */
export function focusLost(): boolean {
  return !document.activeElement || document.activeElement === document.body;
}
