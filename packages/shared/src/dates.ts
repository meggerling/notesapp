/**
 * Due dates on checklist items (docs/ux-plan.md §10). An item keeps its date as data-due="2026-12-20";
 * in Markdown it's "📅 2026-12-20" at the end of the item's line (as Obsidian's Tasks plugin writes it,
 * so assistants know it). People type dates in plain words: "fri", "next week", "dec 20", "in 3 days".
 */

export const DUE_EMOJI = "📅";

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar day written as YYYY-MM-DD. */
export function isIsoDay(s: unknown): s is string {
  if (typeof s !== "string") return false;
  const m = ISO.exec(s);
  if (!m) return false;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** A day as YYYY-MM-DD, in local time. */
export const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Midnight at the start of a YYYY-MM-DD day, in local time. */
export function dayOf(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
/** Days from `a` to `b`, by the calendar (daylight saving doesn't make it 0.96). */
const daysBetween = (a: Date, b: Date) => Math.round((startOfDay(b).getTime() - startOfDay(a).getTime()) / 86_400_000);

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const NUMBERS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

/** "fri", "friday", "fr" → 5. Three letters at least, or the two-letter ones nobody confuses. */
function weekday(word: string): number {
  if (word.length < 2) return -1;
  const i = WEEKDAYS.findIndex((d) => d.startsWith(word) && (word.length >= 3 || ["mo", "tu", "we", "th", "fr", "sa", "su"].includes(word)));
  // "tues", "thur", "thurs", "weds"
  if (i >= 0) return i;
  return { tues: 2, weds: 3, thur: 4, thurs: 4 }[word] ?? -1;
}

/** "dec", "december", "sept" → 11, 8. */
function month(word: string): number {
  if (word.length < 3) return -1;
  if (word === "sept") return 8;
  return MONTHS.findIndex((m) => m.startsWith(word));
}

/** Whether people here write 20/12 rather than 12/20. */
function localDayFirst(): boolean {
  try {
    const parts = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "numeric" }).formatToParts(new Date(2026, 11, 20));
    return parts.findIndex((p) => p.type === "day") < parts.findIndex((p) => p.type === "month");
  } catch {
    return false;
  }
}

/** A month and day, this year or, if that's passed, next year (unless a year was given). */
function monthDay(m: number, d: number, year: number | null, today: Date): Date | null {
  if (m < 0 || m > 11 || d < 1 || d > 31) return null;
  const y = year ?? today.getFullYear();
  let date = new Date(y, m, d);
  if (date.getMonth() !== m) return null; // Feb 30
  if (year === null && date < today) date = new Date(y + 1, m, d);
  return date;
}

const fullYear = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

/**
 * A date typed in plain words, as YYYY-MM-DD, or null if it isn't one. Days of the week mean the next
 * one (today, if it's that day); "next fri" means the Friday of next week.
 */
export function parseDue(input: string, now = new Date(), opts: { dayFirst?: boolean } = {}): string | null {
  const s = input
    .trim()
    .toLowerCase()
    .replace(/(\d)(st|nd|rd|th)\b/g, "$1")
    .replace(/[,]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^(on|by|due|for|until|till) /, "");
  if (!s) return null;
  const today = startOfDay(now);
  const out = (d: Date | null) => (d ? isoDay(d) : null);
  let m: RegExpExecArray | null;

  if (isIsoDay(s)) return s;
  if (/^(today|tod|tdy|now|tonight|this (morning|afternoon|evening))$/.test(s)) return out(today);
  if (/^(tomorrow|tmr|tmrw|tom|2morrow)$/.test(s)) return out(addDays(today, 1));
  if (/^(the )?day after tomorrow$/.test(s)) return out(addDays(today, 2));
  if (s === "yesterday") return out(addDays(today, -1));

  // "in 3 days", "3 days", "in a week", "+2w", "2 weeks from now"
  if ((m = /^(?:in )?(\+)?(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten) ?(d|days?|w|wks?|weeks?|m|mos?|months?|y|yrs?|years?)(?: from (?:now|today))?$/.exec(s))) {
    const n = /^\d+$/.test(m[2]) ? Number(m[2]) : NUMBERS[m[2]];
    const unit = m[3][0];
    if (unit === "d") return out(addDays(today, n));
    if (unit === "w") return out(addDays(today, 7 * n));
    if (unit === "m") return out(new Date(today.getFullYear(), today.getMonth() + n, Math.min(today.getDate(), 28)));
    return out(new Date(today.getFullYear() + n, today.getMonth(), today.getDate()));
  }

  // Weeks start on Monday here.
  const monday = addDays(today, -((today.getDay() + 6) % 7));
  if (/^next week$/.test(s)) return out(addDays(monday, 7));
  if (/^(this |the )?weekend$/.test(s)) return out(today.getDay() === 6 || today.getDay() === 0 ? today : addDays(monday, 5));
  if (/^next weekend$/.test(s)) return out(addDays(monday, 12));
  if (/^(end of (the )?week|eow)$/.test(s)) return out(addDays(monday, 4));
  if (/^next month$/.test(s)) return out(new Date(today.getFullYear(), today.getMonth() + 1, 1));
  if (/^(end of (the )?month|eom)$/.test(s)) return out(new Date(today.getFullYear(), today.getMonth() + 1, 0));
  if (/^next year$/.test(s)) return out(new Date(today.getFullYear() + 1, 0, 1));

  // "fri", "this friday", "next fri"
  if ((m = /^(this |next |coming )?([a-z]+)$/.exec(s))) {
    const w = weekday(m[2]);
    if (w >= 0) {
      if (m[1] === "next ") return out(addDays(monday, 7 + ((w + 6) % 7)));
      return out(addDays(today, (w - today.getDay() + 7) % 7));
    }
  }

  // "dec 20", "december 20 2027", "20 dec", "20 of december"
  if ((m = /^([a-z]+) (\d{1,2})(?: (\d{2}|\d{4}))?$/.exec(s)) && month(m[1]) >= 0) return out(monthDay(month(m[1]), Number(m[2]), m[3] ? fullYear(m[3]) : null, today));
  if ((m = /^(\d{1,2}) (?:of )?([a-z]+)(?: (\d{2}|\d{4}))?$/.exec(s)) && month(m[2]) >= 0) return out(monthDay(month(m[2]), Number(m[1]), m[3] ? fullYear(m[3]) : null, today));
  // "the 20th": this month's, or next month's if it's passed.
  if ((m = /^(?:the )?(\d{1,2})$/.exec(s))) {
    const d = Number(m[1]);
    const date = monthDay(today.getMonth(), d, today.getFullYear(), today);
    if (date && date >= today) return out(date);
    return out(monthDay((today.getMonth() + 1) % 12, d, today.getMonth() === 11 ? today.getFullYear() + 1 : today.getFullYear(), today));
  }
  // "12/20", "20/12" (where that's how dates are written), "12/20/27"
  if ((m = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/.exec(s))) {
    let a = Number(m[1]);
    let b = Number(m[2]);
    const dayFirst = (opts.dayFirst ?? localDayFirst()) || a > 12;
    if (dayFirst && b <= 12) [a, b] = [b, a];
    return out(monthDay(a - 1, b, m[3] ? fullYear(m[3]) : null, today));
  }
  return null;
}

export type DueState = "overdue" | "today" | "soon" | "later";

/** How a due date reads next to its item: "Today", "Tomorrow", "Fri", "Dec 20", and how close it is. */
export function dueLabel(iso: string, now = new Date()): { text: string; state: DueState } {
  const day = dayOf(iso);
  const diff = daysBetween(now, day);
  const short = (opts: Intl.DateTimeFormatOptions) => day.toLocaleDateString(undefined, opts);
  const date = () => short({ month: "short", day: "numeric", ...(day.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
  if (diff < 0) return { text: diff === -1 ? "Yesterday" : date(), state: "overdue" };
  if (diff === 0) return { text: "Today", state: "today" };
  if (diff === 1) return { text: "Tomorrow", state: "soon" };
  if (diff < 7) return { text: short({ weekday: "short" }), state: "soon" };
  return { text: date(), state: "later" };
}

/** The whole date, for a tooltip or a preview: "Friday, December 18". */
export function dueLongLabel(iso: string, now = new Date()): string {
  const day = dayOf(iso);
  return day.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(day.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** Days from today until a due date (negative when it's passed). */
export const daysUntil = (iso: string, now = new Date()) => daysBetween(now, dayOf(iso));
