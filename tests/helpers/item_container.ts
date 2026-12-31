/**
 * Wraps the component in a section keyed by item. Reusing the same markup gives its
 * descendants stable IDs across items. The component and its ancestors inside the section
 * have no IDs.
 * Runs in happy-dom or a browser page without module-scope dependencies.
 */
export function containItem([html, host, key]: readonly [string, string, string]): string {
  const container = document.createElement("section");
  container.id = key;
  container.innerHTML = html;
  const component = container.querySelector(host) as Element;
  for (const [index, element] of [...component.querySelectorAll("*")].entries()) {
    element.id ||= `part-${index}`;
  }
  for (let each = component; each !== container; each = each.parentElement as Element) {
    each.removeAttribute("id");
  }
  return container.outerHTML;
}

/**
 * Records live control values separately from form entries and markup. An unsubmitted
 * draft can change a field's value without changing either. Attribute order is ignored.
 * Runs in happy-dom or a browser page without module-scope dependencies.
 */
export function readItem(): unknown {
  const container = document.querySelector("section") as Element;
  type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  return {
    elements: [...container.querySelectorAll("*")].map((element) => [
      element.localName,
      ...[...element.attributes].map(({ name, value }) => `${name}=${value}`).sort(),
      ...[...element.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => (node as Text).data.trim()),
    ]),
    values: [...container.querySelectorAll<Control>("input, textarea, select")].map((control) => [
      control.id || control.getAttribute("name"),
      control.value,
      "checked" in control && [control.checked, control.indeterminate],
      control.validationMessage,
    ]),
    submitted: [...container.querySelectorAll("form")].map((form) =>
      [...new FormData(form)].map(String),
    ),
  };
}
