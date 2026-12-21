import { validDay } from "@/lib/month-range";

export const holidayLimit = 120;
export type HolidayRange = { start: string; end: string };

const millisecondsPerDay = 86_400_000;

function dayAfter(day: string) {
  return new Date(Date.parse(day) + millisecondsPerDay).toISOString().slice(0, 10);
}

export function groupHolidays(days: string[]): HolidayRange[] {
  const ranges: HolidayRange[] = [];
  for (const day of [...new Set(days)].sort()) {
    const previous = ranges.at(-1);
    if (previous && dayAfter(previous.end) === day) previous.end = day;
    else ranges.push({ start: day, end: day });
  }
  return ranges;
}

export function expandHolidayRanges(starts: string[], ends: string[]): string[] | null {
  if (starts.length !== ends.length) return null;
  const days = new Set<string>();
  for (const [index, start] of starts.entries()) {
    const end = ends[index];
    if (!start && !end) continue;
    if (!validDay(start) || !validDay(end) || start > end) return null;

    let day = start;
    while (true) {
      days.add(day);
      if (days.size > holidayLimit) return null;
      if (day === end) break;
      day = dayAfter(day);
    }
  }
  return [...days].sort();
}
