/*
 * Pure helpers for recognizing `stimeo--*` attributes within parsed markup.
 *
 * These functions know nothing about files or the manifest — they only decode
 * Stimulus's attribute conventions, scoped strictly to the `stimeo--`
 * namespace so a consumer's own controllers are never inspected.
 */

const NAMESPACE_PREFIX = "stimeo--";

/** The named character references that escaping text for HTML writes. */
const NAMED_REFERENCES: ReadonlyMap<string, string> = new Map([
  ["amp", "&"],
  ["apos", "'"],
  ["gt", ">"],
  ["lt", "<"],
  ["quot", '"'],
]);

/**
 * The value a browser reads from attribute text as written, with numeric references and
 * the named ones that escaping produces replaced: `{&quot;a&quot;:1}` → `{"a":1}`.
 * Other names stay as written.
 */
export function decodeCharacterReferences(text: string): string {
  return text.replace(
    /&(?:#(\d+)|#[xX]([\da-fA-F]+)|([a-z]+));/g,
    (reference, decimal?: string, hex?: string, name?: string) => {
      if (name !== undefined) return NAMED_REFERENCES.get(name) ?? reference;
      const code = decimal === undefined ? Number.parseInt(hex ?? "", 16) : Number(decimal);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\uFFFD";
    },
  );
}

/**
 * Converts a Stimulus value name to its attribute token, mirroring Stimulus's
 * own dasherize (e.g. `rootMargin` → `root-margin`).
 */
export function dasherize(value: string): string {
  return value.replace(/([A-Z])/g, (_match, char: string) => `-${char.toLowerCase()}`);
}

/** One whitespace-separated token of an attribute value, and where it begins. */
export interface AttributeToken {
  /** The token itself. */
  readonly name: string;
  /** Offset of the token within the attribute value. */
  readonly start: number;
}

/**
 * The whitespace-separated tokens of an attribute value, each with its offset.
 *
 * Several `data-*` attributes Stimulus reads are token lists, so one element can
 * name several things in one attribute. A repeat collapses onto its first
 * occurrence: an attribute naming the same thing twice names it once, and counting
 * or reporting it twice would describe a page that does not exist.
 *
 * The offset travels with the token because a fix range needs it. Searching the
 * value for the token text instead lands inside an earlier token that contains it,
 * which would rewrite the wrong span.
 */
export function attributeTokens(value: string): AttributeToken[] {
  const tokens: AttributeToken[] = [];
  const seen = new Set<string>();
  const pattern = /\S+/g;
  for (let match = pattern.exec(value); match; match = pattern.exec(value)) {
    if (seen.has(match[0])) continue;
    seen.add(match[0]);
    tokens.push({ name: match[0], start: match.index });
  }
  return tokens;
}

/** Extracts the `stimeo--*` identifiers listed in a `data-controller` value.
 * Duplicates are collapsed (Stimulus connects a repeated identifier once), which
 * keeps downstream scope-based diagnostics from being reported multiple times. */
export function controllerIdentifiers(dataControllerValue: string): string[] {
  return controllerIdentifierTokens(dataControllerValue).map((token) => token.name);
}

/** The same identifiers, each with where it begins, for a fix that rewrites one. */
export function controllerIdentifierTokens(dataControllerValue: string): AttributeToken[] {
  return attributeTokens(dataControllerValue).filter((token) =>
    token.name.startsWith(NAMESPACE_PREFIX),
  );
}

/**
 * If `attrName` is an Stimeo target attribute (`data-{identifier}-target`),
 * returns the controller identifier; otherwise `null`.
 */
export function parseTargetAttr(attrName: string): string | null {
  const match = /^data-(stimeo--[a-z0-9][a-z0-9-]*)-target$/.exec(attrName);
  return match?.[1] ?? null;
}

/** Result of decoding a `data-{identifier}-{value}-value` attribute. */
export interface ParsedValueAttr {
  /** Resolved identifier, or `null` when it matches no known controller. */
  readonly identifier: string | null;
  /** The dasherized value token (e.g. `root-margin`), best-effort when unresolved. */
  readonly valueToken: string;
}

/**
 * Decodes an Stimeo value attribute (`data-{identifier}-{value}-value`).
 *
 * Identifiers may themselves contain hyphens (e.g. `stimeo--command-palette`),
 * so the boundary between identifier and value name is ambiguous from the
 * attribute name alone. We disambiguate against the set of known identifiers,
 * preferring the longest match.
 *
 * @param attrName - The lowercased attribute name.
 * @param knownIdentifiers - All identifiers present in the manifest.
 * @returns The decoded attribute, or `null` if it is not an Stimeo value attr.
 */
export function parseValueAttr(
  attrName: string,
  knownIdentifiers: readonly string[],
): ParsedValueAttr | null {
  const match = /^data-(stimeo--[a-z0-9-]+)-value$/.exec(attrName);
  if (!match) return null;
  const inner = match[1] ?? ""; // identifier + "-" + valueToken

  let best: { identifier: string; valueToken: string } | null = null;
  for (const id of knownIdentifiers) {
    if (inner.startsWith(`${id}-`)) {
      const valueToken = inner.slice(id.length + 1);
      if (valueToken.length > 0 && (!best || id.length > best.identifier.length)) {
        best = { identifier: id, valueToken };
      }
    }
  }
  if (best) return best;

  // Unknown identifier: best-effort split at the first segment after the prefix.
  const rest = inner.slice(NAMESPACE_PREFIX.length);
  const dash = rest.indexOf("-");
  const identifierGuess = dash === -1 ? inner : `${NAMESPACE_PREFIX}${rest.slice(0, dash)}`;
  const valueGuess = dash === -1 ? "" : rest.slice(dash + 1);
  return { identifier: null, valueToken: valueGuess || identifierGuess };
}

/** An Stimeo `data-action` descriptor decoded into its controller and method. */
export interface ActionDescriptor {
  /** The `stimeo--*` controller identifier (e.g. `stimeo--menu`). */
  readonly identifier: string;
  /** Offset of {@link ActionDescriptor.identifier} within the attribute value. */
  readonly identifierStart: number;
  /** The action method name after `#` (e.g. `toggle`), or `""` if absent. */
  readonly method: string;
  /** Offset of {@link ActionDescriptor.method} within the attribute value. */
  readonly methodStart: number;
  /**
   * The explicit event without its global scope suffix, or the default event
   * resolved from the host. Empty when neither is available.
   */
  readonly eventType: string;
  /**
   * Offset of {@link ActionDescriptor.eventType} within the attribute value. A
   * descriptor that omits the event has none written down, and the offset then
   * points at the descriptor's start, which is where one would be spelled.
   */
  readonly eventStart: number;
  /** Whether the listener stands on the window or the document instead of the element. */
  readonly global: boolean;
  /** Whether the `:self` option limits it to events dispatched on the element itself. */
  readonly self: boolean;
}

/** The element a descriptor is written on, as far as the event default needs it. */
export interface DescriptorHost {
  /** Lowercased tag name. */
  readonly tag: string;
  /** The `type` attribute, for the `<input>` split. */
  readonly inputType?: string;
}

/**
 * The event Stimulus binds when a descriptor omits one, by host element.
 *
 * Mirrors Stimulus's own table. An element absent from it has no default at
 * all: Stimulus raises "missing event name" while parsing the token, swallows
 * it, and binds nothing — so an omitted event there is a binding that silently
 * never happens.
 */
const DEFAULT_EVENT_NAMES: Readonly<Record<string, string>> = {
  a: "click",
  button: "click",
  details: "toggle",
  form: "submit",
  input: "input",
  select: "change",
  textarea: "input",
};

/** The arrow after a descriptor's event, plain or escaped as a Rails helper writes it. */
const ARROW = /->|-&gt;/;

/** The event an omitted descriptor resolves to on `host`, or `""` for none. */
function defaultEventFor(host: DescriptorHost | undefined): string {
  if (!host) return "";
  if (host.tag === "input" && host.inputType === "submit") return "click";
  return DEFAULT_EVENT_NAMES[host.tag] ?? "";
}

/**
 * Decodes the Stimeo `data-action` descriptors in an attribute value, e.g.
 * `click->stimeo--menu#toggle keydown->stimeo--menu#onItemKeydown` yields one
 * entry per descriptor. Non-`stimeo--` controllers are skipped (their action
 * surface is out of scope). The method name is read up to the first action
 * option (`:prevent`, `:stop`, …), mirroring Stimulus's descriptor grammar.
 *
 * A descriptor may omit the event, in which case Stimulus fills it in from the
 * element. Pass `host` to resolve it the same way; without it the event reads
 * as `""`, which is what a caller that only wants the identifiers needs.
 */
export function actionDescriptors(
  dataActionValue: string,
  host?: DescriptorHost,
): ActionDescriptor[] {
  const descriptors: ActionDescriptor[] = [];
  for (const { name: descriptor, start } of attributeTokens(dataActionValue)) {
    const hash = descriptor.indexOf("#");
    if (hash === -1) continue;
    let lhs = descriptor.slice(0, hash);
    const arrow = ARROW.exec(lhs);
    let eventType = "";
    let global = false;
    if (arrow) {
      eventType = lhs.slice(0, arrow.index);
      lhs = lhs.slice(arrow.index + arrow[0].length);
      const at = eventType.indexOf("@");
      if (at !== -1) {
        eventType = eventType.slice(0, at);
        global = true;
      }
    } else {
      eventType = defaultEventFor(host);
    }
    if (!lhs.startsWith(NAMESPACE_PREFIX)) continue;
    const call = descriptor.slice(hash + 1);
    const method = /^[a-zA-Z_$][\w$]*/.exec(call)?.[0] ?? "";
    descriptors.push({
      identifier: lhs,
      identifierStart: start + hash - lhs.length,
      method,
      methodStart: start + hash + 1,
      eventType,
      eventStart: start,
      global,
      self: call.split(":").includes("self", 1),
    });
  }
  return descriptors;
}

/**
 * Extracts the `stimeo--*` controller identifiers referenced in a
 * `data-action` value, e.g. `click->stimeo--menu#toggle` yields
 * `["stimeo--menu"]`. Convenience wrapper over {@link actionDescriptors}.
 */
export function actionIdentifiers(dataActionValue: string): string[] {
  return actionDescriptors(dataActionValue).map((d) => d.identifier);
}

/** Whether an attribute name belongs to the Stimeo namespace. */
export function isStimeoDataAttr(attrName: string): boolean {
  return attrName.startsWith(`data-${NAMESPACE_PREFIX}`);
}
