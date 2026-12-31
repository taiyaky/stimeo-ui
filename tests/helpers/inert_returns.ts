/** Records, each time `element` loses its `inert`, whether it was still on the page then. */
export function recordInertReturns(element: HTMLElement): boolean[] {
  const connected: boolean[] = [];
  const { removeAttribute } = element;
  element.removeAttribute = (name) => {
    if (name === "inert" && element.hasAttribute(name)) connected.push(element.isConnected);
    removeAttribute.call(element, name);
  };
  return connected;
}
