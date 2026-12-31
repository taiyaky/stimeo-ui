import { intlFormatter } from "./intl_format";

/** A date/time style keyword accepted by `Intl` `dateStyle` / `timeStyle`. */
type DateTimeStyle = "full" | "long" | "medium" | "short";

/** The valid `Intl` style keywords, used to validate the string-typed values. */
const STYLES = new Set<DateTimeStyle>(["full", "long", "medium", "short"]);

/** Narrows an arbitrary string to a valid {@link DateTimeStyle}, or `undefined`. */
function toStyle(value: string): DateTimeStyle | undefined {
  return (STYLES as Set<string>).has(value) ? (value as DateTimeStyle) : undefined;
}

/**
 * Formats an instant in the viewer's time zone or the supplied zone. An unusable
 * style omits that part. With neither part, or a rejected locale or zone, the caller
 * receives `null` and can keep its authored output.
 */
export function formatDatetime(
  instant: number | Date,
  locale: string | undefined,
  dateStyle: string,
  timeStyle: string,
  timeZone?: string,
): string | null {
  const options: Intl.DateTimeFormatOptions = {
    dateStyle: toStyle(dateStyle),
    timeStyle: toStyle(timeStyle),
  };
  if (options.dateStyle === undefined && options.timeStyle === undefined) return null;
  if (timeZone) options.timeZone = timeZone;
  const formatter = intlFormatter(Intl.DateTimeFormat, locale, options);
  return formatter === null ? null : formatter.format(instant);
}
