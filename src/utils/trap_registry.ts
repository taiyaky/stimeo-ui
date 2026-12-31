import type { AttributeLease } from "./attribute_lease";
import type { FocusOrigin } from "./focus_deposit";
import { sharedRegistry } from "./shared_registry";

/*
 * The active focus traps of each document, as `FocusTrap` keeps them and as the utilities that
 * only read them see them: a component that hides content closes the modals open inside it
 * without carrying the trap itself in its bundle.
 */

/** An active trap as its document's registry holds it, read and set through its fields alone. */
export interface TrapEntry {
  /** The container, or `null` when it cannot be read. */
  readonly container: () => HTMLElement | null;
  readonly backdrop?: () => HTMLElement | null;
  /** Focuses the next stop, or the previous one when `backward`. */
  readonly moveFocus: (backward: boolean) => void;
  /** Focuses where activation does, unless `autoFocus` is off or focus is already inside. */
  readonly refocus: () => void;
  /** Closes the trap's owner, because the place that holds the container is about to go. */
  readonly dismiss: () => void;
  /**
   * `isolate` as read on activation or on the last refresh, kept apart from the `inert` the
   * traps applied, which is empty when every background element was already `inert`.
   */
  isolated: boolean;
  /** The `body` it locked, while it holds a scroll lock. */
  lockedBody: HTMLElement | null;
  /**
   * The most recently activated trap whose container held the opener when this trap
   * activated, while that trap is active: the one that hands this trap its way back if
   * released first.
   */
  openedFrom: TrapEntry | null;
  /** The way back handed over by traps released before it. */
  handedBack: FocusOrigin[];
  /** The way back of this trap, for a release above it whose own leads nowhere. */
  readonly returnTargets: () => Iterable<FocusOrigin>;
}

/**
 * A document's active traps, most recently activated last, its one `Tab` listener, its one
 * morph listener, its pointer and focus listeners, the background elements the traps have
 * made `inert`, the active traps that lock scroll, and where a move without a focused element
 * starts.
 */
export interface TrapRegistry {
  readonly stack: TrapEntry[];
  readonly onKeydown: (event: KeyboardEvent) => void;
  readonly onMorph: () => void;
  readonly onPointerDown: (event: PointerEvent) => void;
  readonly onFocusIn: (event: FocusEvent) => void;
  readonly inerted: Set<HTMLElement>;
  /** Holds the `inert` of each element in `inerted`, whichever file's trap made it so. */
  readonly inert: AttributeLease<HTMLElement>;
  readonly scrollLocks: Set<TrapEntry>;
  /**
   * The sequential focus navigation starting point while traps are active: the position the
   * last pointer press hit, or the last element that took focus, as a live range that keeps
   * its place when what it marks leaves.
   */
  start: Range | null;
  /** Whether `start` is a pointer press that no element has taken focus from yet. */
  pressed: boolean;
}

/** Each document's trap registry; a WeakMap keeps documents collectible. */
export const trapRegistries = sharedRegistry(
  "stimeo-ui.focus-trap.registry.v6",
  () => new WeakMap<Document, TrapRegistry>(),
);
