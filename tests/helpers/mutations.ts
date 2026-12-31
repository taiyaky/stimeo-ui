/** The names of the attributes that change on or inside `element` while `run` runs, in order. */
export async function changedAttributes(
  element: Element,
  run: () => void | Promise<void>,
): Promise<string[]> {
  const names: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const { attributeName } of records) if (attributeName) names.push(attributeName);
  });
  observer.observe(element, { attributes: true, subtree: true });
  // The observer hears of the last change ahead of what waits for the run.
  await run();
  observer.disconnect();
  return names;
}
