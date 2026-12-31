import { byId } from "./dom";
import { KINDS } from "./escape_kinds";
import { press } from "./keyboard";

/*
 * The three components a visitor dismisses from inside, each with one control of its own: the
 * close button `${p}-inside` in `${p}-overlay`. A suite puts one in a place and asks where
 * focus is once it has gone.
 */

/** One notice, and the keys and presses that dismiss it while focus is on its control. */
export interface NoticeKind {
  kind: string;
  markup: (p: string) => string;
  /** Whether it answers Escape itself; `flash` leaves the key to whatever holds it. */
  onEscape: boolean;
}

const fromKinds = (name: string): NoticeKind => {
  const found = KINDS.find(({ kind }) => kind === name);
  if (!found) throw new Error(`no kind ${name}`);
  return { kind: name, markup: (p) => found.markup(p, ""), onEscape: true };
};

export const NOTICES: readonly NoticeKind[] = [
  fromKinds("toast"),
  fromKinds("dismissible"),
  {
    kind: "flash",
    markup: (p) => `
      <div data-controller="stimeo--flash" data-stimeo--flash-target="region"
           data-stimeo--flash-duration-value="0">
        <div id="${p}-overlay" data-stimeo--flash-target="message">Saved
          <button type="button" id="${p}-inside" data-action="stimeo--flash#dismiss">Dismiss</button>
        </div>
      </div>`,
    onEscape: false,
  },
];

/** Each notice with each way a visitor dismisses it from its own control. */
export const DISMISSALS = NOTICES.flatMap((notice) =>
  (notice.onEscape ? (["Escape", "close button"] as const) : (["close button"] as const)).map(
    (how) => ({ ...notice, how }),
  ),
);

/** Dismisses the notice `p` from its own control, which takes focus first. */
export function dismissNotice(p: string, how: (typeof DISMISSALS)[number]["how"]): void {
  const control = byId(`${p}-inside`);
  control.focus();
  if (how === "Escape") press(control, "Escape");
  else control.click();
}
