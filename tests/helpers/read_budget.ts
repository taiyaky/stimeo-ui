/**
 * How many reads a scan gets for each character of its text. A scan that moves
 * forward reads a character a handful of times, whatever the text holds; one that
 * stands still or goes back passes this within milliseconds.
 */
export const READS_PER_CHARACTER = 100;

/**
 * Returns `text` in a form that counts every read of it — a character, its
 * `length`, a method such as `indexOf` — and throws once a scan has made more reads
 * than its length allows.
 *
 * A scan that stops advancing reads the same characters for ever. Counting the reads
 * stops it at the same read on every machine. A limit on the clock leaves a loop that
 * builds a tree racing the memory of its worker, and does not end every loop: V8 can
 * optimize one into code that no script timeout interrupts.
 *
 * The result stands in for the string wherever it is read by index, by `length` or
 * through a string method; `typeof` calls it an object.
 */
export function withReadBudget(text: string, readsPerCharacter = READS_PER_CHARACTER): string {
  const limit = readsPerCharacter * (text.length + 1);
  let reads = 0;
  const counted: unknown = new Proxy(Object(text) as object, {
    get(target, key) {
      reads += 1;
      if (reads > limit) {
        throw new Error(`the scan read its ${text.length} characters more than ${limit} times`);
      }
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(text) : value;
    },
  });
  return counted as string;
}
