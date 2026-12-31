import { toFiniteNumber } from "../utils/coerce";
import { compileRegExp, parseJsonObject } from "../utils/declared_value";
import { decodeNumberValue, matchesNumberBounds } from "../utils/number_bounds";
import { parseStringList } from "../utils/string_list";
import { erbElements, erbRanges, neutralizeErb, unreadOutputs } from "./erb";
import {
  type AttributeToken,
  actionDescriptors,
  attributeTokens,
  controllerIdentifiers,
  controllerIdentifierTokens,
  dasherize,
  decodeCharacterReferences,
  isStimeoDataAttr,
  parseTargetAttr,
  parseValueAttr,
} from "./extract";
import { type ElementNode, type ParsedAttr, parseHtml, walk } from "./html_parser";
import {
  type A11yAlternative,
  type A11yRequirement,
  type ActionParamRule,
  type ContentCondition,
  type ControllerManifest,
  DIAGNOSTIC_CODES,
  type Diagnostic,
  type DiagnosticCode,
  type DiagnosticFix,
  type DiagnosticSeverity,
  type DocumentCondition,
  type ElementCondition,
  type ExpectedActionRule,
  type HostRequirement,
  type HostSelector,
  type Manifest,
  type StringSyntaxConstraint,
  type StringValueConstraint,
  type ValueCondition,
  type ValueConstraint,
} from "./types";

/**
 * Whether `node` sits somewhere under `ancestor`, not counting `node` itself.
 *
 * The narrower of the two containment questions. It answers for a place an element
 * is put into — the content of a `<template>`, which no element can be its own — so
 * an element never satisfies it by carrying the name of the thing holding it.
 * Where the runtime asks `contains`, {@link isSelfOrDescendantOf} is usually the
 * match; a pair that must sit strictly inside its host is the exception.
 */
function isDescendantOf(node: ElementNode, ancestor: ElementNode): boolean {
  for (let current = node.parent; current; current = current.parent) {
    if (current === ancestor) return true;
  }
  return false;
}

/** Whether one element has the tag — and, when named, the attribute — a selector asks for. */
function matchesHost(node: ElementNode, selector: HostSelector): boolean {
  if (node.tag !== selector.tag) return false;
  if (!selector.attr) return true;
  const attr = node.attrs.find((candidate) => candidate.name === selector.attr);
  return attr !== undefined && (selector.values ?? []).includes(attr.value.trim().toLowerCase());
}

/**
 * The nearest ancestor of `node` matching any selector, or a falsy result when
 * none can be named: `null` where the chain is readable the whole way and holds
 * no match, `undefined` where a generated ancestor sits in the way and has no tag
 * to compare. Only the second leaves the host unknown — `null` is the answer that
 * the node reaches no host at all.
 */
function nearestHost(
  node: ElementNode,
  selectors: readonly HostSelector[],
): ElementNode | null | undefined {
  for (let current = node.parent; current; current = current.parent) {
    if (current.origin !== "markup" || current.opaque) return undefined;
    if (selectors.some((selector) => matchesHost(current, selector))) return current;
  }
  return null;
}

/**
 * The core Inspector engine: checks a single HTML/ERB source string against the
 * manifest and returns diagnostics. It is **input-path agnostic** — the same
 * function backs the CLI, the MCP server, and an editor integration alike.
 *
 * The check runs in staged passes:
 * - **Stage 1 (names/spelling):** every `stimeo--*` controller, target, value,
 *   and `data-action` controller **and method** must exist in the manifest.
 *   Literal Values must also satisfy their declared semantic constraints and
 *   statically decidable cross-Value relationships.
 * - **Stage 2 (structure):** required targets must be present within their
 *   controller scope, targets must have an owning controller, and an action the
 *   component depends on must be wired somewhere in the scope.
 * - **Stage 3 (accessibility):** ARIA the controller relies on but does not set
 *   itself (e.g. a dialog's `role`/`aria-modal`/name) must be present on the
 *   relevant target, with the expected value (alternative groups via `or`), and
 *   optionally only in one configuration of the controller's own value.
 *   Sibling passes extend it: **keyboard prerequisites** (declared targets must
 *   be focusable), **managed-aria** (author-futile attributes the controller
 *   owns draw warnings), **composition** (value alignment with a co-located
 *   companion), **event conflicts** (an event that runs an action undoing the press
 *   it comes from), **required companions** (a delegated-to controller must be
 *   present at all), **target declarations** (markup carrying a pattern's role
 *   must be a declared target — the one rule family that reads
 *   attribute → target rather than the reverse), **cardinality** (set-level
 *   count bounds per scope or container), and **idref resolution** (ARIA
 *   reference attributes on scope/target elements must point at an id declared
 *   in the same file — a *warning*, since a reference may legitimately cross a
 *   partial boundary the checker cannot see).
 * - **Stage 4 (fix suggestions):** diagnostics carry a `suggestion` — the
 *   nearest known name for a likely typo, or the exact ARIA to add.
 *
 * Any element may opt out via {@link IGNORE_ATTR} (`data-stimeo-ignore`): an
 * empty value suppresses all diagnostics on the element and its descendants
 * except `unknown-ignore-code`. A whitespace-separated {@link DiagnosticCode}
 * list selects the codes to suppress. Unknown codes are always reported.
 *
 * @remarks
 * Scope is resolved within a single source string. A controller and its targets
 * split across separate Rails partials cannot be correlated, so stage-2 checks
 * assume self-contained markup: one controller and the targets it owns in the
 * same template.
 * Server-rendered **fragments** — markup a controller fetches and appends at
 * runtime (Turbo Streams, incrementally loaded list pages) — are the
 * legitimate exception:
 * declare the runtime host with {@link FRAGMENT_ATTR} on the fragment root and
 * `orphan-target` is suppressed for that identifier (names are still checked).
 * ERB expressions are blanked before parsing. ARIA value checks use their source
 * ranges to skip generated values while checking other attributes on the same element.
 *
 * @param source - Raw HTML/ERB source.
 * @param manifest - The bundled controller manifest to check against.
 * @returns Diagnostics sorted by line then column.
 */
export function checkSource(source: string, manifest: Manifest): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const ranges = erbRanges(source);
  const tree = parseHtml(neutralizeErb(source), erbElements(source), ranges, unreadOutputs(source));
  const known = manifest.controllers;
  const knownIdentifiers = Object.keys(known);

  /**
   * Whether the attribute's value text was (even partially) ERB-generated.
   * Neutralization preserves offsets, so the parser's value range maps 1:1
   * onto the raw source. An attribute decoded from a Rails `data:` hash lives
   * inside an ERB tag by construction and answers for itself instead.
   */
  const isDynamicValue = (attr: ParsedAttr): boolean => {
    if (attr.dynamicValue !== undefined) return attr.dynamicValue;
    const { valueStart, valueEnd } = attr;
    if (valueStart === undefined || valueEnd === undefined) return false;
    return ranges.some(([start, end]) => start < valueEnd && end > valueStart);
  };

  /**
   * Whether a rule's self-value condition holds for this scope, reading the
   * host's **effective** value (the authored attribute, or the rule's declared
   * default when absent). An unconditional rule always holds.
   *
   * Returns `null` when the host value is ERB-generated: the condition is then
   * undecidable, and the caller skips the rule rather than guessing at which
   * configuration the page will render in.
   */
  const conditionHolds = (
    scope: ElementNode,
    identifier: string,
    when: ValueCondition | undefined,
  ): boolean | null => {
    if (!when) return true;
    const hostAttr = scope.attrs.find(
      (a) => a.name === `data-${identifier}-${dasherize(when.value)}-value`,
    );
    if (hostAttr && isDynamicValue(hostAttr)) return null;
    const raw = hostAttr ? readValue(scope, hostAttr) : when.default;
    const effective =
      when.type === "boolean" ? String(!(raw === "0" || raw.toLowerCase() === "false")) : raw;
    return when.equals.includes(effective);
  };

  /**
   * Resolves the inherited `contenteditable` state from statically readable
   * markup. Missing and invalid values inherit; `false` is a boundary.
   */
  const isContentEditable = (element: ElementNode): boolean | null => {
    let current: ElementNode | null = element;
    while (current && current.tag !== "#root") {
      const attr = current.attrs.find((candidate) => candidate.name === "contenteditable");
      if (attr) {
        if (isDynamicValue(attr)) return null;
        const value = attr.value.trim().toLowerCase();
        if (value === "false") return false;
        if (value === "" || value === "true" || value === "plaintext-only") return true;
      }
      current = current.parent;
    }
    return false;
  };

  /**
   * Whether one statically readable element satisfies a host contract.
   * `null` means an ERB-generated attribute controls the answer, so reporting
   * either success or failure would be a guess.
   */
  const hostIsAllowed = (element: ElementNode, rule: HostRequirement): boolean | null => {
    if (element.tag === "button") {
      if (rule.mode === "non-interactive") return false;
      const type = element.attrs.find((attr) => attr.name === "type");
      if (type && isDynamicValue(type)) return null;
      // HTML defaults a missing, empty, or invalid button type to `submit`.
      const effectiveType = type?.value.trim().toLowerCase() || "submit";
      return (rule.buttonTypes ?? []).includes(effectiveType);
    }

    if (element.tag === "input" && rule.inputTypes) {
      const type = element.attrs.find((attr) => attr.name === "type");
      if (type && isDynamicValue(type)) return null;
      // HTML matches the type keyword case-insensitively but untrimmed, so a padded
      // or unknown type is a text field like a missing one; an unlisted one is refused.
      return rule.inputTypes.includes(type?.value.toLowerCase() || "text");
    }

    if (ALWAYS_INTERACTIVE_HOSTS.has(element.tag)) return false;
    if ((element.tag === "a" || element.tag === "area") && hasAttr(element, "href")) return false;
    if ((element.tag === "audio" || element.tag === "video") && hasAttr(element, "controls")) {
      return false;
    }

    const editable = isContentEditable(element);
    return editable === null ? null : !editable;
  };

  /**
   * True when `node` or an ancestor opts out of `code` via the ignore attr.
   *
   * The blanket form — an ignore attribute with no codes — has to be *written*
   * to hold. A generated value reads as empty here whatever it renders as
   * (`data-stimeo-ignore="<%= codes %>"`, or the same hash entry set to an
   * expression), and taking that for the blanket form would let a value nobody
   * can read silence every diagnostic in the subtree, including the definite
   * ones this engine exists to report. Codes that *are* spelled out still
   * suppress themselves, generated neighbors or not.
   */
  const suppressed = (node: ElementNode, code: DiagnosticCode): boolean => {
    if (code === "unknown-ignore-code") return false; // meta-diagnostic: never suppressible
    let current: ElementNode | null = node;
    while (current && current.tag !== "#root") {
      const ignore = current.attrs.find((a) => a.name === IGNORE_ATTR);
      if (ignore) {
        const codes = ignore.value.trim();
        if (codes.length === 0) {
          if (!isDynamicValue(ignore)) return true;
        } else if (codes.split(/\s+/).includes(code)) return true;
      }
      current = current.parent;
    }
    return false;
  };

  /** Suppression-aware diagnostic sink; `owner` anchors the ignore lookup. */
  const report: Reporter = (owner, code, severity, message, at, suggestion, fix): void => {
    if (!suppressed(owner, code)) push(diagnostics, code, severity, message, at, suggestion, fix);
  };

  /**
   * Elements that may carry wiring the checker cannot name: a helper whose
   * `data:` option is not a literal hash, markup whose `data-controller` value is
   * ERB-generated, and markup that writes no `data-controller` but takes attributes
   * from ERB in its start tag. Each can host a controller or declare a
   * target that never reaches the tree, which makes an *absence* around it
   * undecidable rather than wrong — so the structural diagnostics that rest on
   * absence drop to warnings instead of failing a build over markup nobody can
   * see. Names that *are* written stay fully checked; only the conclusions
   * drawn from silence are softened.
   */
  const unresolved = new Set<ElementNode>();

  /**
   * Target declarations whose *name* is generated. The element is there and the
   * controller does own it — only which target it registers as is unknown, so
   * it hides one name from the set below without hiding the element.
   */
  const unnamedTargets: Array<{ node: ElementNode; identifier: string }> = [];

  /**
   * Whether `container` may hold a target of `identifier` that belongs to
   * `scope` and cannot be read.
   *
   * Ownership is what makes this answerable: a helper nobody can enumerate
   * hides targets from the **nearest** enclosing controller of that identifier
   * and from no other, because that is the one the runtime would hand them to.
   * An outer scope of the same identifier is therefore still judged on what the
   * template plainly says.
   */
  const targetsUnreadable = (
    container: ElementNode,
    scope: ElementNode,
    identifier: string,
  ): boolean => {
    for (const node of unresolved) {
      // An element holds one attribute per name, so the target it declares is the only one.
      if (!node.opaque && hasAttr(node, `data-${identifier}-target`)) continue;
      if (isSelfOrDescendantOf(node, container) && findOwner(node, identifier) === scope)
        return true;
    }
    for (const { node, identifier: hidden } of unnamedTargets) {
      if (hidden !== identifier) continue;
      if (isSelfOrDescendantOf(node, container) && findOwner(node, identifier) === scope)
        return true;
    }
    return false;
  };

  /**
   * Whether the action of `rule` may be wired in this scope where the file does not
   * show it: a generated `data-action`, a start tag or helper with attributes nobody
   * can list, or content the file does not show. What stands inside the target the
   * action reveals is left out, because nothing there can be pressed before it runs.
   * Where the rule is about the buttons of some targets, such content counts only
   * inside them: a partial elsewhere is another part of the page.
   */
  const wiringMayBeUnread = (
    scope: ElementNode,
    identifier: string,
    rule: ExpectedActionRule,
  ): boolean => {
    const byName = targetNodes.get(scope)?.get(identifier);
    const revealed = (rule.reveals && byName?.get(rule.reveals)) || [];
    const holders = rule.whenButtonIn?.flatMap((name) => byName?.get(name) ?? []);
    const mayRenderWiring = (node: ElementNode): boolean =>
      mayHoldMore(node) &&
      !revealed.includes(node) &&
      (holders === undefined || holders.some((holder) => isSelfOrDescendantOf(node, holder)));
    let unread = false;
    const visit = (node: ElementNode): void => {
      if (unread || findOwner(node, identifier) !== scope) return;
      if (revealed.some((target) => isDescendantOf(node, target))) return;
      const action = node.attrs.find((attr) => attr.name === "data-action");
      unread =
        node.opaque ||
        node.hasUnreadAttributes ||
        (action !== undefined && isDynamicValue(action)) ||
        mayRenderWiring(node);
    };
    visit(scope);
    walk(scope, visit);
    return unread;
  };

  /**
   * Whether pressing the element runs only what the page wires to it: a button that
   * neither follows a link nor submits a form. A submit button counts once it is
   * certain to stand outside a form; a generated `type` or `role` never does.
   */
  const isPlainButton = (node: ElementNode): boolean => {
    const read = (name: string): string | null | undefined => {
      const attr = node.attrs.find((candidate) => candidate.name === name);
      if (!attr) return undefined;
      return isDynamicValue(attr) ? null : attr.value.trim().toLowerCase();
    };
    const type = read("type");
    if (node.tag === "button" || node.tag === "input") {
      if (type === null) return false;
      if (type === "button" || type === "reset") return true;
      if (node.tag === "input" && type !== "submit" && type !== "image") return false;
      if (read("form") !== undefined) return false;
      // A helper around it may be the form, and so may output the tree has no node for.
      if (nearestHost(node, [{ tag: "form" }]) !== null) return false;
      for (let current = node.parent; current; current = current.parent) {
        if (current.hasUnreadContent) return false;
      }
      return true;
    }
    return read("role") === "button" && read("href") === undefined;
  };

  /** The first button of a scope's `names` targets that no ignore covers, with its target. */
  const findButtonIn = (
    scope: ElementNode,
    identifier: string,
    names: readonly string[],
    code: DiagnosticCode,
  ): { button: ElementNode; target: string } | undefined => {
    for (const target of names) {
      for (const holder of targetNodes.get(scope)?.get(identifier)?.get(target) ?? []) {
        let button: ElementNode | undefined;
        const visit = (node: ElementNode): void => {
          if (button || !isPlainButton(node) || findOwner(node, identifier) !== scope) return;
          if (!suppressed(node, code)) button = node;
        };
        visit(holder);
        walk(holder, visit);
        if (button) return { button, target };
      }
    }
    return undefined;
  };

  /** Whether `node` or one of its ancestors is unresolved. */
  const unresolvedAbove = (node: ElementNode): boolean => {
    let current: ElementNode | null = node;
    while (current && current.tag !== "#root") {
      if (unresolved.has(current)) return true;
      current = current.parent;
    }
    return false;
  };

  /**
   * Controller scope registrations: a node declaring `data-controller`, with the
   * manifest entry of the identifier it declares. Only known identifiers are
   * registered, so every later stage reads the entry without looking it up again.
   */
  const scopes: Array<{ node: ElementNode; identifier: string; controller: ControllerManifest }> =
    [];
  /** Target names found within each scope, keyed by scope node then identifier. */
  const presence = new Map<ElementNode, Map<string, Set<string>>>();
  /** Target *elements* per scope/identifier/target name, for stage-3 ARIA checks. */
  const targetNodes = new Map<ElementNode, Map<string, Map<string, ElementNode[]>>>();
  /** Action methods wired within each scope, with the event that triggers them. */
  const wiredActions = new Map<ElementNode, Map<string, WiredAction[]>>();

  const recordAction = (owner: ElementNode, identifier: string, action: WiredAction): void => {
    let byId = wiredActions.get(owner);
    if (!byId) {
      byId = new Map();
      wiredActions.set(owner, byId);
    }
    const found = byId.get(identifier);
    if (found) found.push(action);
    else byId.set(identifier, [action]);
  };

  const recordPresence = (owner: ElementNode, identifier: string, target: string): void => {
    let byId = presence.get(owner);
    if (!byId) {
      byId = new Map();
      presence.set(owner, byId);
    }
    let set = byId.get(identifier);
    if (!set) {
      set = new Set();
      byId.set(identifier, set);
    }
    set.add(target);
  };

  const recordTargetNode = (
    owner: ElementNode,
    identifier: string,
    target: string,
    el: ElementNode,
  ): void => {
    let byId = targetNodes.get(owner);
    if (!byId) {
      byId = new Map();
      targetNodes.set(owner, byId);
    }
    let byName = byId.get(identifier);
    if (!byName) {
      byName = new Map();
      byId.set(identifier, byName);
    }
    const found = byName.get(target);
    if (found) found.push(el);
    else byName.set(target, [el]);
  };

  /**
   * Whether a rule's content condition holds for one element: how many of a
   * target the element itself holds. Unlike {@link conditionHolds} — which asks
   * about the scope's configuration — this is per element, so sibling targets
   * are judged independently. An unconditional rule always holds.
   *
   * Only statically named targets contribute to the count. A generated target
   * name can leave the count below the number of targets present at runtime.
   */
  const contentHolds = (
    scope: ElementNode,
    identifier: string,
    element: ElementNode,
    condition: ContentCondition | undefined,
  ): boolean => {
    if (!condition) return true;
    const nodes = targetNodes.get(scope)?.get(identifier)?.get(condition.target) ?? [];
    const container = condition.within === "scope" ? scope : element;
    let held = 0;
    for (const node of nodes) if (isSelfOrDescendantOf(node, container)) held += 1;
    if (condition.min !== undefined && held < condition.min) return false;
    if (condition.max !== undefined && held > condition.max) return false;
    return true;
  };

  /**
   * Whether the element's own tag leaves a requirement armed. A tag that names
   * the role natively — `<table>`/`<caption>`, `<fieldset>`/`<legend>`,
   * `<input>`/`<label for>` — disarms it, because the author has a correct
   * spelling that carries no ARIA at all and flagging it would be a false
   * positive. Unconditional requirements always hold.
   */
  const elementHolds = (element: ElementNode, condition: ElementCondition | undefined): boolean =>
    !condition?.exceptTags.includes(element.tag);

  /**
   * How many elements in this file carry each role, tallied during the walk
   * below. It backs {@link DocumentCondition}, whose question — "is there more
   * than one of these?" — no per-element or per-scope view can answer.
   *
   * ERB-generated role values are left out: `role="<%= … %>"` could render as
   * anything, and counting it would escalate a requirement on a guess. Missing
   * one therefore under-counts, which can only *fail* to escalate — never
   * escalate wrongly.
   */
  const roleTally = new Map<string, number>();

  /**
   * The same tally restricted to Tab-reachable elements, for the conditions
   * ARIA qualifies by focusability. Kept as a second map rather than a filter
   * at query time because the walk is the only place the elements are in hand.
   */
  const focusableRoleTally = new Map<string, number>();

  /** Whether a file-level condition holds; absent conditions never escalate. */
  const documentHolds = (condition: DocumentCondition | undefined): boolean => {
    if (condition === undefined) return false;
    const tally = condition.focusable ? focusableRoleTally : roleTally;
    return (tally.get(condition.role) ?? 0) >= condition.atLeast;
  };

  /**
   * Attribute names any target-declaration rule matches on (e.g. `role`).
   * Collected up front so the reverse-direction pass can work from a single
   * shortlist gathered during this walk, instead of re-walking the tree once
   * per scope and rule.
   */
  const declarationAttrs = new Set<string>();
  for (const controller of Object.values(known)) {
    for (const rule of controller.targetDeclarations) declarationAttrs.add(rule.attr);
  }
  /** Elements carrying at least one {@link declarationAttrs} attribute. */
  const declarationCandidates: ElementNode[] = [];

  walk(tree, (node) => {
    const declaredController = node.attrs.find((a) => a.name === "data-controller");
    if (
      node.opaque ||
      (declaredController ? isDynamicValue(declaredController) : node.hasUnreadAttributes)
    ) {
      unresolved.add(node);
    }
    if (declarationAttrs.size > 0 && node.attrs.some((a) => declarationAttrs.has(a.name))) {
      declarationCandidates.push(node);
    }
    const roleAttr = node.attrs.find((a) => a.name === "role");
    if (roleAttr && !isDynamicValue(roleAttr)) {
      const role = roleAttr.value.trim();
      roleTally.set(role, (roleTally.get(role) ?? 0) + 1);
      if (isFocusable(node, "tab")) {
        focusableRoleTally.set(role, (focusableRoleTally.get(role) ?? 0) + 1);
      }
    }
    const authoredValueIdentifiers = new Set<string>();
    for (const attr of node.attrs) {
      // --- suppression declaration: data-stimeo-ignore ---------------------
      if (attr.name === IGNORE_ATTR) {
        // Spell-check the code list so a typo'd suppression cannot silently
        // fail open. Reported directly: this meta-diagnostic is unsuppressible.
        for (const token of attributeTokens(attr.value)) {
          if (!(DIAGNOSTIC_CODES as readonly string[]).includes(token.name)) {
            const best = nearestName(token.name, DIAGNOSTIC_CODES);
            push(
              diagnostics,
              "unknown-ignore-code",
              "warning",
              `Unknown diagnostic code "${token.name}" in ${IGNORE_ATTR}.`,
              attr,
              asDidYouMean(best),
              tokenFix(attr, token, best),
            );
          }
        }
        continue;
      }

      // --- fragment declaration: data-stimeo-fragment ----------------------
      if (attr.name === FRAGMENT_ATTR) {
        const identifiers = attributeTokens(attr.value);
        if (identifiers.length === 0) {
          report(
            node,
            "unknown-controller",
            "error",
            `"${FRAGMENT_ATTR}" must name the fragment's runtime host controller(s).`,
            attr,
          );
        }
        for (const identifier of identifiers) {
          if (!(identifier.name in known)) {
            const best = nearestName(identifier.name, knownIdentifiers);
            report(
              node,
              "unknown-controller",
              "error",
              `Fragment declaration references unknown Stimeo controller "${identifier.name}".`,
              attr,
              asDidYouMean(best),
              tokenFix(attr, identifier, best),
            );
          }
        }
        continue;
      }

      // --- data-controller -------------------------------------------------
      if (attr.name === "data-controller") {
        for (const token of controllerIdentifierTokens(attr.value)) {
          const identifier = token.name;
          const controller = known[identifier];
          if (controller) {
            scopes.push({ node, identifier, controller });
          } else {
            const best = nearestName(identifier, knownIdentifiers);
            report(
              node,
              "unknown-controller",
              "error",
              `Unknown Stimeo controller "${identifier}".`,
              attr,
              asDidYouMean(best),
              tokenFix(attr, token, best),
            );
          }
        }
        continue;
      }

      // --- target attribute: data-{identifier}-target ----------------------
      const targetIdentifier = parseTargetAttr(attr.name);
      if (targetIdentifier) {
        const controller = known[targetIdentifier];
        if (!controller) {
          report(
            node,
            "unknown-controller",
            "error",
            `Target attribute "${attr.name}" references unknown Stimeo controller "${targetIdentifier}".`,
            attr,
            didYouMean(targetIdentifier, knownIdentifiers),
          );
          continue;
        }
        /**
         * Neutralization leaves a literal remnant (`<%= p %>item` → "item"),
         * but the rendered target name is unknown. Treating the remnant as a
         * declaration could suppress a spelling error or count an unrelated
         * target. Partly and fully generated names are both undecidable here.
         */
        const declared = isDynamicValue(attr) ? [] : attributeTokens(attr.value);
        for (const token of declared) {
          if (controller.targets.includes(token.name)) continue;
          const best = nearestName(token.name, controller.targets);
          report(
            node,
            "unknown-target",
            "error",
            `Unknown target "${token.name}" for "${targetIdentifier}". Known targets: ${list(controller.targets)}.`,
            attr,
            asDidYouMean(best),
            tokenFix(attr, token, best),
          );
        }
        const owner = findOwner(node, targetIdentifier);
        if (owner) {
          if (declared.length > 0) {
            // Every name the element declares, so a row that is its own label and
            // its own button answers for each of them where a rule asks.
            for (const token of declared) {
              recordPresence(owner, targetIdentifier, token.name);
              recordTargetNode(owner, targetIdentifier, token.name, node);
            }
          } else if (isDynamicValue(attr)) {
            // The declaration is real; only its name is generated. Counting it
            // as absent would report a target the page may well register.
            unnamedTargets.push({ node, identifier: targetIdentifier });
          }
        } else if (!inDeclaredFragment(node, targetIdentifier)) {
          // An unresolved ancestor is the one place the host could still be,
          // so the target is unplaced rather than orphaned.
          const uncertain = unresolvedAbove(node);
          report(
            node,
            "orphan-target",
            uncertain ? "warning" : "error",
            `Target "${attr.name}" has no enclosing controller "${targetIdentifier}".`,
            attr,
            uncertain ? UNRESOLVED_HOST_HINT : undefined,
          );
        }
        continue;
      }

      // --- value attribute: data-{identifier}-{value}-value ----------------
      if (isStimeoDataAttr(attr.name) && attr.name.endsWith("-value")) {
        const parsed = parseValueAttr(attr.name, knownIdentifiers);
        if (parsed) {
          if (parsed.identifier === null) {
            report(
              node,
              "unknown-controller",
              "error",
              `Value attribute "${attr.name}" references unknown Stimeo controller.`,
              attr,
            );
          } else {
            authoredValueIdentifiers.add(parsed.identifier);
            const controller = known[parsed.identifier];
            const valid =
              controller?.values.some((v) => dasherize(v) === parsed.valueToken) ?? false;
            if (!valid) {
              report(
                node,
                "unknown-value",
                "error",
                `Unknown value "${parsed.valueToken}" for "${parsed.identifier}". Known values: ${list((controller?.values ?? []).map(dasherize))}.`,
                attr,
                didYouMean(parsed.valueToken, (controller?.values ?? []).map(dasherize)),
              );
            } else if (!isDynamicValue(attr)) {
              const constraint = declaredConstraint(controller, parsed.valueToken);
              if (constraint && !valueSatisfiesConstraint(readValue(node, attr), constraint)) {
                // Numeric decoding ignores surrounding whitespace, so the trimmed
                // literal is what the runtime reads. A String contract compares the
                // attribute verbatim, which makes the padding the reason it failed —
                // trimming it away would print the accepted spelling as the rejected one.
                const literal = constraint.type === "string" ? attr.value : attr.value.trim();
                report(
                  node,
                  "invalid-value",
                  "error",
                  `Invalid value "${literal}" for "${parsed.identifier}.${parsed.valueToken}". Expected ${describeValueConstraint(constraint)}.`,
                  attr,
                  constraint.suggestion,
                );
              }
            }
          }
          continue;
        }
      }

      // --- data-action descriptors: controller + method --------------------
      if (attr.name === "data-action") {
        const host = {
          tag: node.tag,
          inputType: node.attrs.find((a) => a.name === "type")?.value,
        };
        // Two descriptors can bind the same action on one element (a click and a
        // key, say). The params they read are the element's, not the descriptor's,
        // so the attribute set is judged once rather than once per binding.
        const paramsChecked = new Set<string>();
        for (const {
          identifier,
          identifierStart,
          method,
          methodStart,
          eventType,
          eventStart,
          global,
          self,
        } of actionDescriptors(attr.value, host)) {
          const controller = known[identifier];
          if (controller && method.length > 0) {
            const owner = findOwner(node, identifier);
            if (owner) {
              recordAction(owner, identifier, {
                element: node,
                attr,
                method,
                eventType,
                global,
                self,
              });
            }
          }
          // Stimulus fills the event in from the element, and refuses to bind at
          // all when the element has none to give. The descriptor reads as wired
          // either way, so only a checker can tell the author it is inert.
          // A helper supplies its own tag, so an element decoded from a `data:`
          // hash cannot say which default applies and is passed over in silence.
          if (
            controller &&
            method.length > 0 &&
            eventType === "" &&
            node.origin === "markup" &&
            !isDynamicValue(attr)
          ) {
            report(
              node,
              "missing-action-event",
              "error",
              `"${identifier}#${method}" omits the event and <${node.tag}> has no default one, so Stimulus never binds it.`,
              attr,
              `Name the event: data-action="<event>->${identifier}#${method}".`,
            );
          }
          if (!controller) {
            const best = nearestName(identifier, knownIdentifiers);
            report(
              node,
              "unknown-action-controller",
              "error",
              `Action references unknown Stimeo controller "${identifier}".`,
              attr,
              asDidYouMean(best),
              tokenFix(attr, { name: identifier, start: identifierStart }, best),
            );
          } else if (method.length > 0 && !controller.actions.includes(method)) {
            const best = nearestName(method, controller.actions);
            report(
              node,
              "unknown-action-method",
              "error",
              `Unknown action "${method}" for "${identifier}". Known actions: ${list(controller.actions)}.`,
              attr,
              asDidYouMean(best),
              tokenFix(attr, { name: method, start: methodStart }, best),
            );
          }
          if (controller && method.length > 0 && !paramsChecked.has(`${identifier}#${method}`)) {
            paramsChecked.add(`${identifier}#${method}`);
            checkActionParams(node, attr, identifier, method, controller);
          }
          // The other half of a declarative wire: the event a part dispatches is
          // as easy to misspell as the method that receives it, and a listener
          // for a name nothing emits binds cleanly and never fires. A generated
          // value could render to anything, so it answers for itself.
          //
          // A descriptor spells the emitting identifier ahead of the event, so
          // locating the name by its text alone finds the identifier whenever the
          // misspelling is a substring of it, and lands in the wrong descriptor
          // whenever a correct one stands first. The fix is therefore cut from the
          // descriptor's own offset, advanced past the prefix the event carries.
          if (!isDynamicValue(attr)) {
            const emitted = /^(stimeo--[a-z0-9-]+):(.+)$/.exec(eventType);
            const source = emitted ? known[emitted[1] as string] : undefined;
            const name = emitted?.[2] as string | undefined;
            if (source && name !== undefined && !source.events.includes(name)) {
              const best = nearestName(name, source.events);
              report(
                node,
                "unknown-action-event",
                "error",
                `Unknown event "${name}" for "${emitted?.[1]}". Known events: ${list(source.events)}.`,
                attr,
                asDidYouMean(best),
                tokenFix(attr, { name, start: eventStart + eventType.length - name.length }, best),
              );
            }
          }
        }
      }
    }

    // --- action params: data-<identifier>-<param>-param -------------------
    // Stimulus assembles `event.params` from these, and nothing about the
    // spelling is reflected, so a name that never arrives reads exactly like one
    // the author never meant to send: the method runs, finds nothing, returns.
    function checkActionParams(
      element: ElementNode,
      action: ParsedAttr,
      identifier: string,
      method: string,
      controller: ControllerManifest,
    ): void {
      const rules = controller.actionParams.filter((rule) => rule.action === method);
      if (rules.length === 0) return;
      // Incomplete markup can hide parameters. Check nonempty literal values,
      // but skip diagnostics for missing, empty, or misspelled parameters.
      const readable = !isDynamicValue(action) && element.origin === "markup" && !element.opaque;
      const expected = new Map<string, ActionParamRule>(
        rules.map((rule) => [`data-${identifier}-${dasherize(rule.param)}-param`, rule]),
      );
      for (const [attrName, rule] of expected) {
        const written = element.attrs.find((candidate) => candidate.name === attrName);
        if (!written) {
          if (!rule.required || !readable) continue;
          const confusable = confusableParamAttr(element, attrName, rule.param);
          report(
            element,
            "missing-action-param",
            "error",
            confusable
              ? `"${identifier}#${method}" reads its "${rule.param}" param, and "${confusable.name}" is not the attribute Stimulus builds it from.`
              : `"${identifier}#${method}" reads its "${rule.param}" param, which nothing on this element supplies.`,
            confusable ?? action,
            rule.suggestion,
          );
          continue;
        }
        if (isDynamicValue(written)) continue;
        // Enum readers compare the raw text; numeric readers use Stimulus's
        // JSON-first action-param decoder before applying the numeric grammar.
        const value = written.value;
        if (value.length === 0) {
          // A required empty param supplies no usable instruction. An optional
          // numeric param still wins over event detail, so report the bad value.
          if (!readable) continue;
          if (rule.numeric && !rule.required) {
            report(
              element,
              "invalid-action-param",
              "error",
              `"${value}" is not a finite "${rule.param}" this action reads.`,
              written,
              rule.suggestion,
            );
            continue;
          }
          if (!rule.required) continue;
          report(
            element,
            "missing-action-param",
            "error",
            `"${identifier}#${method}" reads its "${rule.param}" param, and "${attrName}" carries no value.`,
            written,
            rule.suggestion,
          );
          continue;
        }
        if (rule.numeric || rule.integer) {
          const numeric = toFiniteNumber(decodeActionParamLiteral(value));
          if (numeric === null || (rule.integer && !Number.isInteger(numeric))) {
            report(
              element,
              "invalid-action-param",
              "error",
              `"${value}" is not an "${rule.param}" this action reads. It accepts ${rule.integer ? "a whole number" : "a finite number"}.`,
              written,
              rule.suggestion,
            );
            continue;
          }
        }
        if (!rule.allowedValues || rule.allowedValues.includes(value)) continue;
        const best = nearestName(value, rule.allowedValues);
        report(
          element,
          "invalid-action-param",
          "error",
          `"${value}" is not a "${rule.param}" this action reads. It accepts ${list(rule.allowedValues)}.`,
          written,
          asDidYouMean(best) ?? rule.suggestion,
          best !== undefined && written.valueStart !== undefined
            ? {
                start: written.valueStart,
                end: written.valueStart + written.value.length,
                text: best,
                title: `Replace with "${best}"`,
              }
            : undefined,
        );
      }
      if (!readable) return;
      // An attribute in this controller's own namespace that names no target, no
      // Value and no param it has is an author reaching for one of them. The
      // library never hand-writes that namespace, so a near miss here is theirs.
      for (const candidate of element.attrs) {
        if (!candidate.name.startsWith(`data-${identifier}-`)) continue;
        if (expected.has(candidate.name)) continue;
        if (parseTargetAttr(candidate.name) || candidate.name.endsWith("-value")) continue;
        const best = [...expected.keys()].find((name) => namesTheParam(candidate.name, name));
        if (best === undefined) continue;
        report(
          element,
          "confusable-action-param",
          "warning",
          `"${candidate.name}" is not an attribute Stimulus reads. Action params are named "<param>-param".`,
          candidate,
          `Did you mean ${best}?`,
        );
      }
    }

    /**
     * Whether `written` is an attempt at `attrName`: the same name with the `-param`
     * suffix left off, or a near miss of it. Dropping the suffix is too many edits
     * for a distance test, and it is the spelling an author reaches for.
     */
    function namesTheParam(written: string, attrName: string): boolean {
      if (written === attrName) return false;
      return `${written}-param` === attrName || nearestName(written, [attrName]) !== undefined;
    }

    /** The attribute on `element` an author most likely meant as `attrName`. */
    function confusableParamAttr(
      element: ElementNode,
      attrName: string,
      param: string,
    ): ParsedAttr | undefined {
      // A bare `data-<param>` is what the namespace gets dropped to. It only ever
      // sharpens a report already firing on the absent attribute: outside this
      // controller's namespace such a name is the consumer's own to use.
      const bare = `data-${dasherize(param)}`;
      return element.attrs.find(
        (candidate) => candidate.name === bare || namesTheParam(candidate.name, attrName),
      );
    }

    // --- relationships between literal Values -----------------------------
    // Run once per element rather than once per attribute so an invalid pair
    // produces one actionable diagnostic. Missing attributes use the public
    // defaults declared by the rule; dynamic or non-finite peers defer to the
    // runtime fallback and the scalar finite-value diagnostics respectively.
    for (const identifier of authoredValueIdentifiers) {
      const controller = known[identifier];
      if (!controller) continue;
      for (const relation of controller.valueRelations) {
        const leftAttr = node.attrs.find(
          (attr) => attr.name === `data-${identifier}-${dasherize(relation.left)}-value`,
        );
        const rightAttr = node.attrs.find(
          (attr) => attr.name === `data-${identifier}-${dasherize(relation.right)}-value`,
        );
        const at = rightAttr ?? leftAttr;
        if (
          !at ||
          (leftAttr && isDynamicValue(leftAttr)) ||
          (rightAttr && isDynamicValue(rightAttr))
        ) {
          continue;
        }

        const left = leftAttr ? decodeNumericValue(leftAttr.value) : relation.leftDefault;
        const right = rightAttr ? decodeNumericValue(rightAttr.value) : relation.rightDefault;
        if (!Number.isFinite(left) || !Number.isFinite(right)) continue;
        if (relation.operator === "less-than-or-equal" && left <= right) continue;

        report(
          node,
          "invalid-value",
          "error",
          `Invalid values for "${identifier}": "${relation.left}" (${left}) must be less than or equal to "${relation.right}" (${right}).`,
          at,
          relation.suggestion,
        );
      }
    }
  });

  /**
   * Whether the targets of `identifier` that `scope` owns can be read
   * exhaustively from within `container` (the scope itself, or one of its
   * container targets when a rule counts per container).
   *
   * A scope declared on a Rails helper cannot be: the helper's own rendered
   * subtree is invisible, so a `data:`-declared `stimeo--listbox` on `f.select`
   * would otherwise be reported as missing every target the helper itself
   * emits. Anything unreadable that the same scope would own hides targets the
   * same way.
   */
  const scopeIsComplete = (
    container: ElementNode,
    scope: ElementNode,
    identifier: string,
  ): boolean => container.origin === "markup" && !targetsUnreadable(container, scope, identifier);

  // --- Stage 2: required targets per scope ---------------------------------
  for (const { node, identifier, controller } of scopes) {
    const complete = scopeIsComplete(node, node, identifier);
    const present = presence.get(node)?.get(identifier) ?? new Set<string>();
    for (const required of controller.requiredTargets) {
      if (!present.has(required)) {
        report(
          node,
          "missing-required-target",
          complete ? "error" : "warning",
          `"${identifier}" is missing required target "${required}".`,
          node,
          complete ? undefined : UNRESOLVED_TARGET_HINT,
        );
      }
    }
  }

  // --- Stage 2: conditional targets per scope ------------------------------
  // Presence rules look for a target anywhere in this scope. Rules that require
  // containment or a shared host also inspect the target elements.
  for (const { node, identifier, controller } of scopes) {
    const complete = scopeIsComplete(node, node, identifier);
    const present = presence.get(node)?.get(identifier) ?? new Set<string>();
    for (const rule of controller.conditionalTargets) {
      if (!present.has(rule.whenPresent)) continue;
      const nodesOf = (target: string): readonly ElementNode[] =>
        targetNodes.get(node)?.get(identifier)?.get(target) ?? [];
      const owners = nodesOf(rule.whenPresent);
      // `requireInside` asks where the part sits, not merely whether it exists:
      // a `<template>` is cloned at runtime, so a part outside it never reaches
      // the clone and the controller refuses to build.
      const hosts = rule.requireSameHost;
      const sharesHost = (target: string, selectors: readonly HostSelector[]): boolean => {
        const hostOf = (el: ElementNode) => nearestHost(el, selectors);
        // Only the halves that land in a readable host are judged. A template helper
        // that emits the host leaves nothing in the parsed tree, and a half standing
        // outside every host reaches none of them, so neither answers for the rest.
        const ownerHosts = owners
          .map(hostOf)
          .filter((host): host is ElementNode => host !== null && host !== undefined);
        const candidates = nodesOf(target);
        // Every host holding one half needs its own counterpart: a complete pair in
        // one submit control says nothing about the control beside it. A counterpart
        // a helper stands above (`undefined`) is left to answer for any of them,
        // because that helper may well emit the control it belongs to; one whose
        // chain is readable the whole way and holds no host (`null`) answers for
        // none, since at runtime it sits outside every one of them.
        return ownerHosts.every((ownerHost) =>
          candidates.some((el) => {
            const host = hostOf(el);
            if (host === null) return false;
            return host ? host === ownerHost : true;
          }),
        );
      };
      // A host named by target rather than by tag: both sides must land inside the
      // same declared element, so a pair split across two triggers is two incomplete
      // pairs rather than one complete set. A scope whose hosts are all generated
      // leaves the question undecidable, exactly as a tag-described host does.
      const sharesTargetHost = (target: string, hostTarget: string): boolean => {
        const hostNodes = nodesOf(hostTarget);
        // Strictly inside: the widget hides the side the state does not show, and a
        // half that is the host itself goes out of view with the control it labels,
        // leaving nothing to press. `contains` answers for the host, so the pair has
        // to be judged by where it sits rather than by what the runtime resolves.
        const hostOf = (el: ElementNode): ElementNode | null =>
          hostNodes.find((host) => isDescendantOf(el, host)) ?? null;
        // Only the halves that land in a host are judged. One sitting outside every
        // readable host says nothing either way — a helper may render the host it
        // belongs to — so it is set aside, and a scope whose hosts are all generated
        // asks nothing of the other half.
        const ownerHosts = owners.map(hostOf).filter((host) => host !== null);
        const candidates = nodesOf(target);
        // Every host holding one half needs its own counterpart: a complete pair in one
        // header says nothing about the header whose other half is missing, and a half
        // outside every host reaches none of them at runtime.
        return ownerHosts.every((ownerHost) => candidates.some((el) => hostOf(el) === ownerHost));
      };
      const satisfied = (target: string): boolean => {
        const hostTarget = rule.requireSameTargetHost;
        if (hostTarget) return sharesTargetHost(target, hostTarget);
        if (hosts) return sharesHost(target, hosts);
        if (rule.requireInside)
          return nodesOf(target).some((el) => owners.some((owner) => isDescendantOf(el, owner)));
        return present.has(target);
      };
      const missing = rule.require.filter((target) => !satisfied(target));
      if (missing.length === 0) continue;
      report(
        node,
        "missing-conditional-target",
        complete ? "error" : "warning",
        rule.requireSameTargetHost
          ? `"${identifier}" requires ${list(missing)} in the same "${rule.requireSameTargetHost}" as its "${rule.whenPresent}".`
          : hosts
            ? `"${identifier}" requires ${list(missing)} in the same ${rule.hostLabel ?? "element"} as its "${rule.whenPresent}".`
            : rule.requireInside
              ? `"${identifier}" requires ${list(missing)} inside its "${rule.whenPresent}".`
              : `"${identifier}" has a "${rule.whenPresent}" target, which also requires ${list(missing)}.`,
        node,
        complete ? rule.suggestion : UNRESOLVED_TARGET_HINT,
      );
    }
  }

  // --- Stage 2a: the one row a <template> holds ---------------------------
  // A row is cloned on its own, so the node appended is the node a later removal
  // takes back. A template holding anything else renders only the part the row
  // covers — or, when the row is not the element that carries the declared
  // target, nothing at all.
  for (const { node, identifier, controller } of scopes) {
    const complete = scopeIsComplete(node, node, identifier);
    const nodesOf = (target: string): readonly ElementNode[] =>
      targetNodes.get(node)?.get(identifier)?.get(target) ?? [];
    const hint = complete ? undefined : UNRESOLVED_TARGET_HINT;
    for (const rule of controller.templateRoots) {
      for (const template of nodesOf(rule.template)) {
        // The controller reads `HTMLTemplateElement.content`, so the target has
        // to be a `<template>` before its contents mean anything. A generated
        // node has no tag to compare, and answers for itself.
        if (template.origin === "markup" && template.tag !== "template") {
          report(
            node,
            "invalid-template-root",
            complete ? "error" : "warning",
            `"${identifier}" requires its "${rule.template}" to be a <template>, ` +
              `and it is a <${template.tag}>.`,
            template,
            hint ?? rule.suggestion,
          );
          continue;
        }
        // ERB inside the template stands for markup nobody can read here: how
        // many elements it renders, and which targets they carry, are both
        // undecidable, and reporting either way would be a guess.
        if (template.children.some((child) => child.origin === "erb")) continue;
        const rows = template.children;
        const row = rows[0];
        // Content that parses to no element at all is undecidable: neutralized
        // ERB leaves the same empty template behind as an author who wrote one,
        // and a row rendered entirely by the server is a supported spelling. The
        // runtime, where it reports one, names an empty template once per
        // connection instead.
        if (rows.length === 0) continue;
        if (rows.length !== 1 || !row) {
          report(
            node,
            "invalid-template-root",
            complete ? "error" : "warning",
            `"${identifier}" requires its "${rule.template}" to hold exactly one element, ` +
              `and it holds ${rows.length}.`,
            template,
            hint ?? rule.suggestion,
          );
          continue;
        }
        if (!rule.rootTarget) continue;
        // A target whose name is generated hides which one this element declares,
        // so the element is there and only the answer is missing.
        if (unnamedTargets.some((entry) => entry.node === row && entry.identifier === identifier)) {
          continue;
        }
        if (nodesOf(rule.rootTarget).includes(row)) continue;
        report(
          node,
          "invalid-template-root",
          complete ? "error" : "warning",
          `"${identifier}" requires the one element in its "${rule.template}" to be its ` +
            `"${rule.rootTarget}" itself.`,
          row,
          hint ?? rule.suggestion,
        );
      }
    }
  }

  // --- Stage 2b: required actions per configured element ------------------
  // Optional interactive variants can be structurally complete and expose a
  // Tab stop while remaining inert because the consumer omitted the one action
  // binding that activates them. The rule checks the exact host and event, not
  // merely the method appearing somewhere else in the controller scope.
  for (const { node, identifier, controller } of scopes) {
    const wired = wiredActions.get(node)?.get(identifier) ?? [];
    for (const rule of controller.requiredActions) {
      if (conditionHolds(node, identifier, rule.when) !== true) continue;
      const elements =
        rule.target === ""
          ? [node]
          : (targetNodes.get(node)?.get(identifier)?.get(rule.target) ?? []);
      for (const element of elements) {
        const actionAttr = element.attrs.find((attr) => attr.name === "data-action");
        if (element.opaque) continue;
        if (actionAttr ? isDynamicValue(actionAttr) : element.hasUnreadAttributes) continue;
        const satisfied = wired.some(
          (action) =>
            action.element === element &&
            action.method === rule.action &&
            rule.eventTypes.includes(action.eventType),
        );
        if (satisfied) continue;
        const where = rule.target === "" ? "scope element" : `"${rule.target}" target`;
        report(
          element,
          "missing-required-action",
          "error",
          `The ${where} of "${identifier}" requires action "${rule.action}" on ${list(rule.eventTypes)} in this configuration.`,
          element,
          rule.suggestion,
        );
      }
    }
  }

  // --- Stage 2c: action completion per scope -------------------------------
  // An action that opens a state the controller cannot close on its own. The
  // markup is well-formed either way and nothing throws, so the only symptom of
  // a missing exit is a control that never comes back.
  for (const { node, identifier, controller } of scopes) {
    const wired = wiredActions.get(node)?.get(identifier) ?? [];
    if (wired.length === 0) continue;
    for (const rule of controller.actionCompletion) {
      const opens = wired.some(
        (action) => action.method === rule.opens && rule.whenTriggeredBy.includes(action.eventType),
      );
      if (!opens) continue;
      if (wired.some((action) => rule.closedBy.includes(action.method))) continue;
      if (rule.escapeValue) {
        const attrName = `data-${identifier}-${dasherize(rule.escapeValue)}-value`;
        const authored = node.attrs.find((attr) => attr.name === attrName);
        // A generated bound is undecidable, and an author who wrote the escape
        // at all is answering this rule — only a literal zero leaves it open.
        if (authored && (isDynamicValue(authored) || Number(authored.value.trim()) !== 0)) continue;
      }
      report(
        node,
        "missing-action-completion",
        "warning",
        `"${identifier}" opens a state with "${rule.opens}" here, and nothing in this scope closes it.`,
        node,
        rule.suggestion,
      );
    }
  }

  // --- Stage 2d: actions nothing in the scope runs -------------------------
  // The counterpart of 2b for an action any element may run: no element is named, so
  // the scope is judged as a whole, and a rule about the buttons of some targets reports
  // the button. An absence is evidence only where the wiring could be read, and a script
  // may call the method, so the level is a warning.
  for (const { node, identifier, controller } of scopes) {
    const wired = wiredActions.get(node)?.get(identifier) ?? [];
    for (const rule of controller.expectedActions ?? []) {
      if (wired.some((action) => action.method === rule.action)) continue;
      if (wiringMayBeUnread(node, identifier, rule)) continue;
      let at = node;
      let message = `Nothing in this scope wires "${rule.action}" of "${identifier}".`;
      if (rule.whenButtonIn) {
        const held = findButtonIn(node, identifier, rule.whenButtonIn, "unwired-action");
        if (!held) continue;
        at = held.button;
        message = `The "${held.target}" target of "${identifier}" holds a button, and nothing in this scope wires "${rule.action}".`;
      }
      report(at, "unwired-action", "warning", message, at, rule.suggestion);
    }
  }

  // --- Stage 3: accessibility (ARIA) per scope -----------------------------
  for (const { node, identifier, controller } of scopes) {
    for (const req of controller.a11y) {
      // Apply the requirement only when the controller configuration matches.
      if (conditionHolds(node, identifier, req.when) !== true) continue;
      // The root scope ("") is the controller element; otherwise the target's
      // own element(s). Targets that are absent are stage 2's concern, not ours
      // — we only judge accessibility of markup that is actually present.
      const elements =
        req.target === ""
          ? [node]
          : (targetNodes.get(node)?.get(identifier)?.get(req.target) ?? []);
      // A file-level precondition arms the requirement at all; without it the
      // markup is complete as written, so nothing below should run.
      if (req.whenDocument && !documentHolds(req.whenDocument)) continue;
      // Escalation is a property of the file, not of any one element, so it is
      // resolved once per requirement rather than per element.
      const severity: DiagnosticSeverity = documentHolds(req.escalateWhen)
        ? "error"
        : (req.severity ?? "error");
      for (const el of elements) {
        if (!hasReadableMarkup(el)) continue;
        // Contents are judged per element: two sibling menus of one menubar can
        // legitimately disagree about whether the requirement applies to them.
        if (!contentHolds(node, identifier, el, req.whenContains)) continue;
        // So is the tag: one file can spell the same role both natively and
        // with a div, and only the div needs the author to supply a name.
        if (!elementHolds(el, req.whenElement)) continue;
        checkA11y(report, el, identifier, req, severity, isDynamicValue);
      }
    }
  }

  // --- Stage 3: keyboard prerequisites per scope ---------------------------
  // Declared targets whose contract makes the author responsible for
  // focusability must be natively focusable or carry tabindex/contenteditable.
  for (const { node, identifier, controller } of scopes) {
    for (const req of controller.keyboard) {
      const reach = req.reach ?? "tab";
      const elements = targetNodes.get(node)?.get(identifier)?.get(req.target) ?? [];
      for (const el of elements) {
        if (!hasReadableMarkup(el)) continue;
        const tabindex = el.attrs.find((a) => a.name === "tabindex");
        if (tabindex ? isDynamicValue(tabindex) : el.hasUnreadAttributes) continue;
        if (!isFocusable(el, reach)) {
          const problem =
            reach === "tab"
              ? 'not in the Tab order (needs a native control or tabindex="0")'
              : "not focusable (needs a native control or tabindex)";
          report(
            el,
            "keyboard-inaccessible",
            "error",
            `The "${req.target}" target of "${identifier}" is ${problem}.`,
            el,
            req.suggestion,
          );
        }
      }
    }
  }

  // --- Stage 3: supported host elements per scope --------------------------
  /**
   * A native interactive host contributes its own activation model. A rule can
   * admit button types or input types whose activation the controller supports.
   * Other interactive hosts can duplicate controller-owned key handling or cause
   * an unrelated side effect such as form submission.
   */
  for (const { node, identifier, controller } of scopes) {
    for (const rule of controller.hosts) {
      const elements =
        rule.target === ""
          ? [node]
          : (targetNodes.get(node)?.get(identifier)?.get(rule.target) ?? []);
      const where = rule.target === "" ? "scope element" : `"${rule.target}" target`;
      for (const element of elements) {
        if (!hasReadableMarkup(element)) continue;
        if (hostIsAllowed(element, rule) !== false) continue;
        // A button is rejected for its type only where some types are admitted;
        // a non-interactive rule rejects the tag, whatever type it renders.
        const byType = element.tag === "button" && rule.mode !== "non-interactive";
        const type = byType ? element.attrs.find((attr) => attr.name === "type") : undefined;
        const detail = byType
          ? `the unsupported ${type ? `type="${type.value}"` : 'implicit type="submit"'}`
          : `an unsupported interactive <${element.tag}>`;
        report(
          element,
          "invalid-host",
          "error",
          `The ${where} of "${identifier}" uses ${detail} host.`,
          type ?? element,
          rule.suggestion,
        );
      }
    }
  }

  // --- Stage 3: author-futile (controller-managed) attributes --------------
  for (const { node, identifier, controller } of scopes) {
    for (const rule of controller.managedAria) {
      const elements =
        rule.target === ""
          ? [node]
          : (targetNodes.get(node)?.get(identifier)?.get(rule.target) ?? []);
      const where = rule.target === "" ? "scope element" : `"${rule.target}" target`;
      for (const el of elements) {
        if (!hasReadableMarkup(el)) continue;
        for (const name of rule.attrs) {
          const attr = el.attrs.find((a) => a.name === name);
          if (!attr) continue;
          report(
            el,
            "managed-aria",
            "warning",
            `${name} on the ${where} of "${identifier}" is managed by the controller at runtime.`,
            attr,
            rule.suggestion,
          );
        }
      }
    }
  }

  // --- Stage 3: attributes forbidden by the surrounding markup -------------
  // Warn about authored attributes that may be stale given the current contents.
  // A template can contain some items while the application is still loading more.
  for (const { node, identifier, controller } of scopes) {
    for (const rule of controller.forbiddenAria) {
      const elements =
        rule.target === ""
          ? [node]
          : (targetNodes.get(node)?.get(identifier)?.get(rule.target) ?? []);
      const where = rule.target === "" ? "scope element" : `"${rule.target}" target`;
      for (const el of elements) {
        if (!hasReadableMarkup(el)) continue;
        if (!contentHolds(node, identifier, el, rule.whenContains)) continue;
        for (const name of rule.attrs) {
          const attr = el.attrs.find((a) => a.name === name);
          if (!attr) continue;
          // An ERB-generated value could render to anything, so a rule that
          // names specific values cannot decide it. A rule forbidding the
          // attribute outright still can: presence is static.
          if (rule.values && (isDynamicValue(attr) || !rule.values.includes(attr.value.trim()))) {
            continue;
          }
          report(
            el,
            "forbidden-aria",
            "warning",
            `${name} on the ${where} of "${identifier}" may conflict with the surrounding markup.`,
            attr,
            rule.suggestion,
          );
        }
      }
    }
  }

  // --- Stage 3: cross-controller composition values ------------------------
  // Value-alignment contracts between a host controller and a co-located
  // companion (e.g. sortable's sort axis vs roving's orientation). Both sides
  // are judged by their *effective* value — the authored attribute, or the
  // rule's declared default when absent — because these contracts exist
  // precisely where the companion's default does not match the host's. An
  // ERB-generated value on either side makes the rule undecidable, so it is
  // skipped rather than guessed at.
  for (const { node, identifier, controller } of scopes) {
    for (const rule of controller.compositions) {
      const targeted = targetNodes.get(node)?.get(identifier)?.get(rule.target);
      // An absent optional container target falls back to the scope element
      // when the rule says the runtime does the same (e.g. sortable's `list`).
      const elements =
        rule.target === "" ? [node] : (targeted ?? (rule.fallbackToScope ? [node] : []));
      const where = rule.target === "" || !targeted ? "scope element" : `"${rule.target}" target`;
      const when = rule.when;
      if (conditionHolds(node, identifier, when) !== true) continue;
      const hostContext = when ? ` (${when.value} ${list(when.equals)})` : "";
      for (const el of elements) {
        // An unenumerable `data:` hash may hold the co-controller's value
        // attribute itself, so its absence cannot be read as a default.
        if (el.opaque) continue;
        const declared = el.attrs.find((a) => a.name === "data-controller");
        if (!declared || !controllerIdentifiers(declared.value).includes(rule.coController)) {
          continue;
        }
        const coAttrName = `data-${rule.coController}-${dasherize(rule.require.value)}-value`;
        const coAttr = el.attrs.find((a) => a.name === coAttrName);
        if (coAttr && isDynamicValue(coAttr)) continue;
        const effective = coAttr ? coAttr.value.trim() : rule.require.default;
        if (rule.require.oneOf.includes(effective)) continue;
        const [canonical] = rule.require.oneOf;
        if (!coAttr) {
          report(
            el,
            "composition-mismatch",
            "error",
            `"${identifier}"${hostContext} requires the co-located "${rule.coController}" on its ${where} to set ${coAttrName} to ${list(rule.require.oneOf)} (its default is "${rule.require.default}").`,
            el,
            rule.suggestion,
          );
        } else {
          report(
            el,
            "composition-mismatch",
            "error",
            `${coAttrName}="${coAttr.value}" on the ${where} of "${identifier}"${hostContext} must be ${list(rule.require.oneOf)}.`,
            coAttr,
            rule.suggestion,
            canonical !== undefined
              ? valueFix(coAttr, canonical, `Set ${coAttrName} to "${canonical}"`)
              : undefined,
          );
        }
      }
    }
  }

  // --- Stage 3: events that undo the action they run ------------------------
  // The wiring is judged from the part that dispatches the event: which descriptors its
  // event reaches, and whether its Values make that a conflict. A generated Value or
  // event list, attributes nobody can list and a partly generated descriptor all leave
  // it undecided. One descriptor is reported once, however many emitters it hears.
  const conflicting = new Set<WiredAction>();
  for (const { node: emitter, identifier, controller } of scopes) {
    for (const rule of controller.eventConflicts ?? []) {
      if (emitter.opaque || emitter.hasUnreadAttributes) continue;
      if (conditionHolds(emitter, identifier, rule.when) !== true) continue;
      const { value, anyOf } = rule.whenListed;
      const declared = emitter.attrs.find(
        (a) => a.name === `data-${identifier}-${dasherize(value)}-value`,
      );
      if (declared && isDynamicValue(declared)) continue;
      const listed = parseStringList(declared ? readValue(emitter, declared) : "", anyOf);
      if (!listed.some((name) => anyOf.includes(name))) continue;

      const event = `${identifier}:${rule.event}`;
      const targets = targetNodes.get(emitter)?.get(identifier);
      const exempt = rule.exceptInside.flatMap((name) => targets?.get(name) ?? []);
      for (const [receiver, byId] of wiredActions) {
        if (exempt.some((region) => isSelfOrDescendantOf(receiver, region))) continue;
        for (const [receiverId, methods] of Object.entries(rule.runs)) {
          for (const action of byId.get(receiverId) ?? []) {
            if (action.eventType !== event || !methods.includes(action.method)) continue;
            if (isDynamicValue(action.attr) || conflicting.has(action)) continue;
            const reached = action.self
              ? action.element === emitter
              : action.global || isSelfOrDescendantOf(emitter, action.element);
            if (!reached) continue;
            conflicting.add(action);
            report(
              action.element,
              "composition-mismatch",
              "warning",
              `"${event}" runs "${action.method}" of "${receiverId}" while "${rule.when.value}" of "${identifier}" is ${list(rule.when.equals)}.`,
              action.attr,
              rule.suggestion,
            );
          }
        }
      }
    }
  }

  // --- Stage 3: required companion controllers -----------------------------
  // The mirror image of the composition pass: that one guards *how* a
  // co-located companion is configured and stays silent when it was never
  // added, which is right for optional compositions and blind to the mandatory
  // ones. Here the companion carries behavior the host never implements, so its
  // absence is the failure — reported on the element that should have declared
  // it. An ERB-generated `data-controller` is undecidable and skipped.
  for (const { node, identifier, controller } of scopes) {
    for (const rule of controller.companions) {
      const elements =
        rule.target === ""
          ? [node]
          : (targetNodes.get(node)?.get(identifier)?.get(rule.target) ?? []);
      const where = rule.target === "" ? "scope element" : `"${rule.target}" target`;
      for (const el of elements) {
        // Same reason as the composition pass: a hash nobody can enumerate may
        // already name the companion.
        if (el.opaque) continue;
        const declared = el.attrs.find((a) => a.name === "data-controller");
        if (declared ? isDynamicValue(declared) : el.hasUnreadAttributes) continue;
        if (declared && controllerIdentifiers(declared.value).includes(rule.controller)) continue;
        report(
          el,
          "missing-companion",
          "error",
          `The ${where} of "${identifier}" must also declare "${rule.controller}" in data-controller.`,
          declared ?? el,
          rule.suggestion,
          // Appending to an existing list is unambiguous; creating the
          // attribute from nothing is an insertion the anchor cannot express.
          declared
            ? valueFix(
                declared,
                `${declared.value.trim()} ${rule.controller}`.trim(),
                `Add "${rule.controller}" to data-controller`,
              )
            : undefined,
        );
      }
    }
  }

  // --- Stage 3: reverse-direction target declarations ----------------------
  // Elements that wear the pattern's role but were never declared as a target.
  // Every forward rule reads the controller's target set, so this is the one
  // failure they structurally cannot see: to them the element does not exist,
  // while assistive technology announces it as part of the widget. Ownership
  // goes to the *nearest* enclosing controller of the same identifier, so
  // nested instances judge only their own subtree.
  for (const { node, identifier, controller } of scopes) {
    if (controller.targetDeclarations.length === 0) continue;
    const targetAttrName = `data-${identifier}-target`;
    for (const rule of controller.targetDeclarations) {
      for (const el of declarationCandidates) {
        const marker = el.attrs.find((a) => a.name === rule.attr);
        if (!marker || isDynamicValue(marker)) continue;
        const value = marker.value.trim();
        if (value.length === 0) continue;
        if (rule.values && !rule.values.includes(value)) continue;
        if (findOwner(el, identifier) !== node) continue;
        const declaredAs = el.attrs.find((a) => a.name === targetAttrName);
        if (
          declaredAs &&
          !isDynamicValue(declaredAs) &&
          attributeTokens(declaredAs.value).some((token) => token.name === rule.target)
        ) {
          continue;
        }
        if (declaredAs && isDynamicValue(declaredAs)) continue;
        report(
          el,
          "undeclared-target",
          "error",
          `${rule.attr}="${value}" inside "${identifier}" is not declared as its "${rule.target}" target, so the controller never manages it.`,
          marker,
          rule.suggestion,
        );
      }
    }
  }

  // --- Stage 3: set-level cardinality --------------------------------------
  // Counts, not per-element judgements: "exactly one trigger in this wrapper",
  // "at most one selected option". Both failures are silent at runtime — the
  // first extra element is either ignored forever or normalized away on connect
  // — so the authored source is the only place the mistake is still visible.
  // Counting follows the runtime's own ownership rule: the Stimulus target set.
  for (const { node, identifier, controller } of scopes) {
    for (const rule of controller.cardinality) {
      if (conditionHolds(node, identifier, rule.when) !== true) continue;
      const byName = targetNodes.get(node)?.get(identifier);
      const counted = byName?.get(rule.target) ?? [];
      const containers = rule.within === "" ? [node] : (byName?.get(rule.within) ?? []);
      const what = describeCounted(rule.target, rule.attr, rule.values);
      const where = rule.within === "" ? "controller scope" : `"${rule.within}" target`;
      for (const container of containers) {
        if (rule.excludeTemplateContents && crossesTemplateContent(container, node)) continue;
        // Counted by their *literal* markup. A rule that pins specific values
        // skips any ERB-touched one: neutralization blanks the tag in place, so
        // reading what is left would take `<%= prefix %>true` for a literal
        // "true" and invent a match the rendering may never produce. Dropping
        // it under-counts instead, which can only hide a violation, never
        // fabricate one. A rule that merely requires the attribute counts it
        // either way, and correctly so: presence is static even when the value
        // is not. Either way the literal elements stand on their own, so a
        // definite over-count among them is still reported rather than waved
        // off as undecidable — `aria-selected="<%= … %>"` is ordinary Rails,
        // and letting one sibling switch the whole rule off would leave it
        // firing on almost no real markup.
        const matched: Array<{ el: ElementNode; at: Anchor }> = [];
        for (const el of counted) {
          if (!isSelfOrDescendantOf(el, container)) continue;
          if (rule.excludeTemplateContents && crossesTemplateContent(el, node)) continue;
          if (rule.attr === undefined) {
            matched.push({ el, at: el });
            continue;
          }
          const attr = el.attrs.find((a) => a.name === rule.attr);
          if (!attr) continue;
          if (rule.values && (isDynamicValue(attr) || !rule.values.includes(attr.value.trim()))) {
            continue;
          }
          matched.push({ el, at: attr });
        }
        if (rule.max !== undefined && matched.length > rule.max) {
          // Anchored on the elements *past* the limit: the ones the runtime
          // drops. The first `max` are the selection the page will actually
          // show, so pointing at them would name the wrong markup.
          for (const { el, at } of matched.slice(rule.max)) {
            report(
              el,
              "cardinality-violation",
              rule.severity ?? "error",
              `"${identifier}" allows at most ${rule.max} ${what} per ${where}, but found ${matched.length}.`,
              at,
              rule.suggestion,
            );
          }
        }
        if (rule.min !== undefined && matched.length < rule.min) {
          // A short count only means "short" where every element is visible: a
          // container rendered by a helper may hold the missing ones. Over-count
          // needs no such guard — the literal elements stand on their own.
          const complete = scopeIsComplete(container, node, identifier);
          // Nothing to point at when the count is short, so the container is
          // the anchor — it is also the element the author has to fix.
          report(
            container,
            "cardinality-violation",
            complete ? (rule.severity ?? "error") : "warning",
            `"${identifier}" requires at least ${rule.min} ${what} per ${where}, but found ${matched.length}.`,
            container,
            complete ? rule.suggestion : UNRESOLVED_TARGET_HINT,
          );
        }
      }
    }
  }

  // --- Stage 3: ARIA idref resolution --------------------------------------
  // Scope/target elements are where the rules above push authors to write
  // reference attributes; a token that resolves to no id in the same file is
  // (at best) split across partials and (at worst) a typo that silently
  // empties an accessible name. Warning severity: only this file is visible.
  const ids = new Set<string>();
  walk(tree, (node) => {
    const id = node.attrs.find((a) => a.name === "id");
    if (!id || isDynamicValue(id)) return;
    const value = id.value.trim();
    if (value.length > 0 && !/\s/.test(value)) ids.add(value);
  });

  const anchored = new Set<ElementNode>(scopes.map((scope) => scope.node));
  for (const byIdentifier of targetNodes.values()) {
    for (const byName of byIdentifier.values()) {
      for (const els of byName.values()) {
        for (const el of els) anchored.add(el);
      }
    }
  }
  for (const el of anchored) {
    for (const attr of el.attrs) {
      if (!IDREF_ATTRS.has(attr.name) || isDynamicValue(attr)) continue;
      for (const token of attributeTokens(attr.value)) {
        if (!ids.has(token.name)) {
          const best = nearestName(token.name, [...ids]);
          report(
            el,
            "unresolved-idref",
            "warning",
            `${attr.name} references id "${token.name}", but no element in this file declares it.`,
            attr,
            asDidYouMean(best),
            tokenFix(attr, token, best),
          );
        }
      }
    }
  }

  diagnostics.sort((a, b) => a.line - b.line || a.column - b.column);
  return diagnostics;
}

/**
 * The contract on one declared Value, from either field.
 *
 * Reads optional `valueSyntaxConstraints` when the manifest supplies an array.
 */
function declaredConstraint(
  controller: ControllerManifest | undefined,
  valueToken: string,
): ValueConstraint | StringSyntaxConstraint | undefined {
  const matches = (candidate: { value: string }): boolean =>
    dasherize(candidate.value) === valueToken;
  const syntax = controller?.valueSyntaxConstraints;
  return (
    controller?.valueConstraints.find(matches) ??
    (Array.isArray(syntax) ? syntax.find(matches) : undefined)
  );
}

/** Decodes a literal Value according to its family, then applies its contract. */
function valueSatisfiesConstraint(
  raw: string,
  constraint: ValueConstraint | StringSyntaxConstraint,
): boolean {
  if (constraint.type === "string") return stringValueSatisfies(raw, constraint);
  const value = decodeNumericValue(raw);
  if (constraint.finite === true && !matchesNumberBounds(value, { ...constraint, finite: true }))
    return false;
  if (constraint.finite !== true) {
    const bounds = {
      ...constraint,
      finite: undefined,
      allowInfinity: constraint.allowInfinity ?? "both",
    } as const;
    if (!matchesNumberBounds(value, bounds)) return false;
  }
  if (constraint.greaterThan !== undefined && !(value > constraint.greaterThan)) return false;
  return true;
}

/** Decodes a Number Value exactly as Stimulus does. */
function decodeNumericValue(raw: string): number {
  return decodeNumberValue(raw);
}

/**
 * Applies a String contract, using the same readers the controllers use at
 * runtime so the static verdict and the runtime fallback cannot drift apart.
 */
function stringValueSatisfies(
  raw: string,
  constraint: StringValueConstraint | StringSyntaxConstraint,
): boolean {
  if (!("syntax" in constraint)) return constraint.allowedValues.includes(raw);
  if (constraint.syntax === "regexp") return compileRegExp(raw, "exact") !== null;
  // An empty literal declares nothing, which is what the Value's default already
  // says; only an attempt that failed is worth reporting.
  if (raw === "") return true;
  const parsed = parseJsonObject(raw);
  if (parsed === null) return false;
  return Object.values(parsed).every(
    (source) =>
      typeof source === "string" &&
      (constraint.entries !== "regexp" || compileRegExp(source, "exact") !== null),
  );
}

/** Human-readable expectation used in the diagnostic message. */
function describeValueConstraint(constraint: ValueConstraint | StringSyntaxConstraint): string {
  if (constraint.type === "string") return describeStringConstraint(constraint);
  const parts = [constraint.finite || constraint.allowInfinity ? "a finite number" : "a number"];
  if (constraint.greaterThan !== undefined) {
    parts.push(`greater than ${constraint.greaterThan}`);
  }
  if (constraint.exclusiveMin !== undefined) parts.push(`greater than ${constraint.exclusiveMin}`);
  if (constraint.min !== undefined) parts.push(`at least ${constraint.min}`);
  if (constraint.max !== undefined) parts.push(`at most ${constraint.max}`);
  if (constraint.allowedValues) parts.push(`among ${constraint.allowedValues.join(", ")}`);
  if (constraint.allowInfinity) parts.push(`or ${constraint.allowInfinity} infinity`);
  if (constraint.integer) parts.push("with no fractional part");
  return parts.join(" ");
}

/** The half of {@link describeValueConstraint} that words a String contract. */
function describeStringConstraint(
  constraint: StringValueConstraint | StringSyntaxConstraint,
): string {
  if (!("syntax" in constraint)) return `one of ${list(constraint.allowedValues)}`;
  if (constraint.syntax === "regexp") return "a valid regular expression";
  return constraint.entries === "regexp"
    ? "a JSON object whose values are valid regular expressions"
    : "a JSON object of strings";
}

/**
 * Why a structural check stopped at a warning. Both hints say "the checker
 * cannot see this", never "the markup is wrong" — the reader needs the
 * difference, because the two call for opposite fixes.
 */
const UNRESOLVED_TARGET_HINT =
  "Part of this scope is rendered by a helper, a non-literal data: hash or generated attributes, so the target may exist at runtime.";
/** See {@link UNRESOLVED_TARGET_HINT}. */
const UNRESOLVED_HOST_HINT =
  "Generated attributes on the target element or an ancestor may declare the controller at runtime.";

/**
 * Whether the element's *whole* attribute set is readable from the template.
 * An element decoded from a Rails `data:` hash carries exactly its `data-*`
 * attributes: its tag name, `role`, `aria-*` and `tabindex` are supplied by the
 * helper and never appear in the source, so their absence is not evidence and a
 * rule that reads them has to stay silent rather than report the whole helper.
 */
function hasReadableMarkup(el: ElementNode): boolean {
  return el.origin === "markup";
}

/**
 * The value the page's attribute holds. A helper escapes its string on output, so only
 * markup holds character references.
 */
function readValue(el: ElementNode, attr: ParsedAttr): string {
  return el.origin === "markup" ? decodeCharacterReferences(attr.value) : attr.value;
}

/** The Value whose address the lazy-frame controller hands to its frame. */
const LAZY_FRAME_URL = "data-stimeo--lazy-frame-url-value";

/**
 * Whether elements the file does not show may stand in `el`: ERB output renders them, or
 * a Turbo frame fetches them.
 */
function mayHoldMore(el: ElementNode): boolean {
  return (
    el.hasUnreadContent ||
    el.attrs.some(
      ({ name }) => name === LAZY_FRAME_URL || (name === "src" && el.tag === "turbo-frame"),
    )
  );
}

/**
 * Where a diagnostic is anchored in the source: an attribute (position of the
 * attribute name) or an element (position of the tag's `<`). Knowing which of
 * the two it is lets {@link push} derive the anchored token's length.
 */
type Anchor = ParsedAttr | ElementNode;

/** One `data-action` descriptor, as wired to an action of the scope that owns it. */
interface WiredAction {
  readonly element: ElementNode;
  /** The `data-action` attribute that spells it. */
  readonly attr: ParsedAttr;
  readonly method: string;
  readonly eventType: string;
  /** Whether it listens on the window or the document. */
  readonly global: boolean;
  /** Whether it takes only events dispatched on {@link element}. */
  readonly self: boolean;
}

/** Suppression-aware diagnostic sink bound to a source's ignore declarations. */
type Reporter = (
  owner: ElementNode,
  code: DiagnosticCode,
  severity: DiagnosticSeverity,
  message: string,
  at: Anchor,
  suggestion?: string,
  fix?: DiagnosticFix,
) => void;

/**
 * Checks one accessibility requirement against a present element. The base
 * `attrs`/`values` pair and each `or` alternative are alternatives (OR): the
 * requirement is met when at least one candidate attribute is present, and —
 * where the requirement constrains no value — holds a non-empty one.
 *
 * Value checking is resolved **per attribute name** by unioning the allowed
 * values across every group that lists that name — so a value valid in *any*
 * of its groups is accepted (a group without `values` accepts anything). This
 * matters when the same attribute appears in more than one group: a value
 * that is valid in one group must not be flagged just because another group
 * lists a different set. Distinct attributes still stand alone, so an authored
 * `aria-live="off"` is flagged even next to a valid `role="status"`.
 *
 * `severity` applies to the **missing** case only. A present attribute holding
 * a value the rule rejects stays an `error` whatever level the requirement
 * carries: the author demonstrably meant to satisfy the rule and got it wrong,
 * which is a definite defect, not the "could be clearer" the recommended level
 * describes. This is the same reasoning that reports an invalid value even when
 * another `or` group is already satisfied.
 */
function checkA11y(
  report: Reporter,
  el: ElementNode,
  identifier: string,
  req: A11yRequirement,
  severity: DiagnosticSeverity,
  isDynamicValue: (attr: ParsedAttr) => boolean,
): void {
  const groups: readonly A11yAlternative[] = [
    { attrs: req.attrs, values: req.values },
    ...(req.or ?? []),
  ];
  const where = req.target === "" ? "scope element" : `"${req.target}" target`;

  // Per attribute name: the union of allowed values across the groups that
  // list it (`anyValue` when some group leaves the value unconstrained).
  const allowedByAttr = new Map<string, { anyValue: boolean; values: Set<string> }>();
  for (const group of groups) {
    for (const name of group.attrs) {
      let entry = allowedByAttr.get(name);
      if (!entry) {
        entry = { anyValue: false, values: new Set() };
        allowedByAttr.set(name, entry);
      }
      if (!group.values) entry.anyValue = true;
      else for (const value of group.values) entry.values.add(value);
    }
  }

  const invalid: Array<{ attr: ParsedAttr; values: readonly string[] }> = [];
  let anyPresent = false;
  let blank: ParsedAttr | undefined;
  for (const [name, allowed] of allowedByAttr) {
    const attr = el.attrs.find((a) => a.name === name);
    if (!attr) continue;
    // The attribute is present, but only the rendered page can supply its value.
    if (isDynamicValue(attr)) {
      anyPresent = true;
      continue;
    }
    // Unconstrained attributes still need a nonempty value. For constrained
    // attributes the allowed-value check below provides a specific correction.
    if (allowed.anyValue && attr.value.trim() === "") {
      blank ??= attr;
      continue;
    }
    anyPresent = true;
    if (!allowed.anyValue && !allowed.values.has(attr.value.trim())) {
      invalid.push({ attr, values: [...allowed.values] });
    }
  }

  if (!anyPresent) {
    // Attributes the start tag takes from ERB may supply any of these.
    if (el.hasUnreadAttributes) return;
    // The verb tracks the level: saying "requires" for ARIA's *recommended*
    // names would misreport the contract in the one line most readers act on.
    const verb = severity === "warning" ? "recommends" : "requires";
    report(
      el,
      "missing-aria",
      severity,
      blank
        ? `${blank.name} is empty on the ${where} of "${identifier}", which ${verb} a value there.`
        : `"${identifier}" ${verb} ${describeAttrs([...allowedByAttr.keys()])} on its ${where}.`,
      blank ?? el,
      req.suggestion,
    );
    return;
  }
  for (const { attr, values } of invalid) {
    // The attribute exists but holds a wrong value, so the rule's "Add …"
    // suggestion would mislead — point at the value fix instead. When exactly
    // one value is allowed the correction is unambiguous, so emit it as a
    // machine fix too; multi-valued rules stay a human decision.
    const [only] = values;
    report(
      el,
      "invalid-aria-value",
      "error",
      `${attr.name}="${attr.value}" is not valid on the ${where} of "${identifier}". Expected ${list(values)}.`,
      attr,
      `Set ${attr.name} to ${list(values)}.`,
      values.length === 1 && only !== undefined
        ? valueFix(attr, only, `Set ${attr.name} to "${only}"`)
        : undefined,
    );
  }
}

/**
 * Whether `node` is `container` itself or lives inside it.
 *
 * The same question `Node.contains` answers, so this is the one to ask wherever the
 * widget resolves parts against a host at runtime. A target declaration is a token
 * list, so one element can be both the host and a part of it, and reading that as
 * two separate elements would refuse markup the widget drives.
 */
function isSelfOrDescendantOf(node: ElementNode, container: ElementNode): boolean {
  let current: ElementNode | null = node;
  while (current) {
    if (current === container) return true;
    current = current.parent;
  }
  return false;
}

/**
 * Names what a cardinality rule counts, e.g. `"option" targets with
 * aria-selected="true"` — so the diagnostic says which subset the number
 * refers to rather than leaving the reader to infer it from the bound.
 */
function describeCounted(
  target: string,
  attr: string | undefined,
  values: readonly string[] | undefined,
): string {
  if (attr === undefined) return `"${target}" targets`;
  const constrained = values && values.length > 0 ? ` set to ${list(values)}` : "";
  return `"${target}" targets with ${attr}${constrained}`;
}

/** Tags focusable without an authored `tabindex` (input handled separately). */
const NATIVE_FOCUSABLE_TAGS = new Set(["button", "select", "textarea", "summary"]);

/** Native interactive hosts a controller must never repurpose wholesale. */
const ALWAYS_INTERACTIVE_HOSTS = new Set([
  "input",
  "select",
  "textarea",
  "label",
  "summary",
  "details",
  "iframe",
  "object",
  "embed",
]);

/** Presence check for boolean and ordinary attributes alike. */
function hasAttr(element: ElementNode, name: string): boolean {
  return element.attrs.some((attr) => attr.name === name);
}

/**
 * Whether the tag is natively focusable **as authored**. `input` is focusable
 * *unless* `type="hidden"` (never rendered, never focusable); `a`/`area` are
 * focusable only with an `href`. Deliberately does **not** consider `disabled`,
 * `hidden`, or `inert`: those are usually intentional states, and — crucially —
 * this library's roving contracts keep items inside an ancestor-`hidden`
 * container until opened (a closed `<ul role="menu" hidden>`), so treating them
 * as non-focusable would false-positive on every correct menu.
 */
function isNativelyFocusable(el: ElementNode): boolean {
  if (NATIVE_FOCUSABLE_TAGS.has(el.tag)) return true;
  if (el.tag === "input") {
    const type = (el.attrs.find((a) => a.name === "type")?.value ?? "").trim().toLowerCase();
    return type !== "hidden";
  }
  if (el.tag === "a" || el.tag === "area") return el.attrs.some((a) => a.name === "href");
  return false;
}

/** Leading base-10 integer in `tabindex`, or `null` when absent or unparseable. */
function tabindexValue(el: ElementNode): number | null {
  const attr = el.attrs.find((a) => a.name === "tabindex");
  if (!attr) return null;
  const parsed = Number.parseInt(attr.value.trim(), 10);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Static focusability floor for the keyboard-prerequisite pass, per the rule's
 * {@link KeyboardRequirement.reach}:
 *
 * - `"tab"`: the element must be in the Tab order — natively focusable /
 *   `contenteditable` with no `tabindex`, or `tabindex >= 0`. A `tabindex="-1"`
 *   or a value with no leading integer fails this check.
 * - `"focus"`: the controller focuses it programmatically, so any parseable
 *   `tabindex` (including the roving `-1`), a natively focusable element, or
 *   `contenteditable` suffices.
 *
 * Presence-only otherwise — the set-level roving invariant is runtime state.
 */
function isFocusable(el: ElementNode, reach: "tab" | "focus"): boolean {
  const hasTabindex = el.attrs.some((a) => a.name === "tabindex");
  if (hasTabindex) {
    const value = tabindexValue(el);
    if (value === null) return false; // present but invalid → not reliably focusable
    return reach === "tab" ? value >= 0 : true;
  }
  return isNativelyFocusable(el) || isContentEditable(el);
}

/**
 * Whether `contenteditable` makes the element focusable. Bare `contenteditable`
 * / `="true"` / `="plaintext-only"` are editable (focusable); only the explicit
 * `="false"` opts out, so it must not count as focusable.
 */
function isContentEditable(el: ElementNode): boolean {
  const attr = el.attrs.find((a) => a.name === "contenteditable");
  return attr !== undefined && attr.value.trim().toLowerCase() !== "false";
}

/**
 * ARIA attributes whose value is an idref (list); the idref-resolution pass
 * checks each token against the ids declared in the same file.
 */
const IDREF_ATTRS = new Set([
  "aria-activedescendant",
  "aria-controls",
  "aria-describedby",
  "aria-details",
  "aria-errormessage",
  "aria-flowto",
  "aria-labelledby",
  "aria-owns",
]);

/**
 * Suppresses diagnostics on an element and its descendants. An empty value
 * suppresses all codes except `unknown-ignore-code`. A whitespace-separated
 * {@link DiagnosticCode} list selects which other codes to suppress.
 */
const IGNORE_ATTR = "data-stimeo-ignore";

/** Whether a target belongs to template contents outside its controller's DOM tree. */
function crossesTemplateContent(node: ElementNode, scope: ElementNode): boolean {
  if (node === scope) return false;
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.tag === "template") return true;
    if (parent === scope) return false;
  }
  return false;
}

/** Climbs the ancestor chain (including `node`) for the nearest owning scope. */
function findOwner(node: ElementNode, identifier: string): ElementNode | null {
  let current: ElementNode | null = node;
  while (current && current.tag !== "#root") {
    const dataController = current.attrs.find((a) => a.name === "data-controller");
    if (dataController && controllerIdentifiers(dataController.value).includes(identifier)) {
      return current;
    }
    current = current.parent;
  }
  return null;
}

/**
 * Declares a server-rendered **fragment**: markup a controller fetches and
 * appends at runtime inside its own scope (a Turbo Stream template, an
 * incrementally fetched page of list items). Its value is the runtime host —
 * whitespace-separated `stimeo--*` identifiers. Targets inside the declaration
 * are exempt from `orphan-target` for exactly those identifiers; every name is
 * still spell-checked against the manifest, including the declaration itself.
 * Deliberately single-dash (`data-stimeo-`, not `data-stimeo--`) so it can never
 * collide with a controller's own `data-stimeo--<id>-*` attribute namespace.
 */
const FRAGMENT_ATTR = "data-stimeo-fragment";

/** Whether `node` (or an ancestor) declares itself a fragment of `identifier`. */
function inDeclaredFragment(node: ElementNode, identifier: string): boolean {
  let current: ElementNode | null = node;
  while (current && current.tag !== "#root") {
    const declared = current.attrs.find((a) => a.name === FRAGMENT_ATTR);
    if (declared?.value.split(/\s+/).includes(identifier)) return true;
    current = current.parent;
  }
  return false;
}

/**
 * Length of the token an anchor points at: the attribute name, or the opening
 * `<tag` (the `<` plus the tag name) for element anchors. Both are the text the
 * source holds — except where the source spells the anchor differently from the
 * value carried here, in which case it says so with `sourceLength`.
 */
function anchorLength(at: Anchor): number {
  if (at.sourceLength !== undefined) return at.sourceLength;
  return "name" in at ? at.name.length : at.tag.length + 1;
}

/** Appends a diagnostic positioned at the given source location. */
function push(
  out: Diagnostic[],
  code: DiagnosticCode,
  severity: DiagnosticSeverity,
  message: string,
  at: Anchor,
  suggestion?: string,
  fix?: DiagnosticFix,
): void {
  out.push({
    code,
    severity,
    message,
    line: at.line,
    column: at.column,
    length: anchorLength(at),
    suggestion,
    fix,
  });
}

/**
 * Machine fix replacing `token` inside the attribute's value with
 * `replacement`, at the offset the token carries. Returns undefined when there
 * is no replacement, the attribute is boolean (no value offsets), or the token
 * is empty.
 */
function tokenFix(
  attr: ParsedAttr,
  token: AttributeToken,
  replacement: string | undefined,
): DiagnosticFix | undefined {
  if (replacement === undefined || attr.valueStart === undefined || token.name.length === 0) {
    return undefined;
  }
  const start = attr.valueStart + token.start;
  return {
    start,
    end: start + token.name.length,
    text: replacement,
    title: `Replace with "${replacement}"`,
  };
}

/** Machine fix replacing the attribute's entire value. */
function valueFix(attr: ParsedAttr, replacement: string, title: string): DiagnosticFix | undefined {
  if (attr.valueStart === undefined || attr.valueEnd === undefined) return undefined;
  return { start: attr.valueStart, end: attr.valueEnd, text: replacement, title };
}

/** Formats a name list for human-readable messages. */
function list(names: readonly string[]): string {
  return names.length > 0 ? names.map((n) => `"${n}"`).join(", ") : "(none)";
}

/** Describes a set of "any of" attributes, e.g. `aria-labelledby or aria-label`. */
function describeAttrs(attrs: readonly string[]): string {
  return attrs.join(" or ");
}

/**
 * Stage-4 typo candidate: the nearest known name when it is close enough to
 * be a plausible misspelling, else undefined. The threshold scales with name
 * length but is capped, so unrelated names never produce a misleading match.
 * Feeds both the human suggestion ({@link didYouMean}) and the machine fix.
 */
function nearestName(name: string, candidates: readonly string[]): string | undefined {
  if (name.length === 0) return undefined;
  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const distance = levenshtein(name, candidate);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  const threshold = Math.min(3, Math.floor(name.length / 2) + 1);
  return best !== undefined && bestDistance <= threshold ? best : undefined;
}

/** Formats a {@link nearestName} candidate as the human-readable suggestion. */
function asDidYouMean(best: string | undefined): string | undefined {
  return best === undefined ? undefined : `Did you mean "${best}"?`;
}

/**
 * Stage-4 typo suggestion: `Did you mean "x"?`, or undefined when nothing is
 * close. Exported for the MCP server's `stimeo_controller` unknown-id hint.
 */
export function didYouMean(name: string, candidates: readonly string[]): string | undefined {
  return asDidYouMean(nearestName(name, candidates));
}

/** Classic dynamic-programming Levenshtein edit distance. */
function levenshtein(a: string, b: string): number {
  const rows = a.length;
  const cols = b.length;
  if (rows === 0) return cols;
  if (cols === 0) return rows;
  let prev = Array.from({ length: cols + 1 }, (_, j) => j);
  for (let i = 1; i <= rows; i++) {
    const curr = [i];
    for (let j = 1; j <= cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        (curr[j - 1] as number) + 1,
        (prev[j] as number) + 1,
        (prev[j - 1] as number) + cost,
      );
    }
    prev = curr;
  }
  return prev[cols] as number;
}

/** Decodes one authored action param with Stimulus's JSON-first, raw-text fallback. */
function decodeActionParamLiteral(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
