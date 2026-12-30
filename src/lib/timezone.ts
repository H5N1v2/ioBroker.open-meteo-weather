// Timezone-independent helpers for parsing Open-Meteo date and time strings.
//
// Open-Meteo returns calendar dates as "YYYY-MM-DD" and local wall-clock times
// as "YYYY-MM-DDTHH:MM" without an explicit UTC offset. These helpers convert
// them without relying on the local timezone of the Node.js process.

/** Wall-clock date/time components in a specific timezone. */
export interface WallClockParts {
	/** Calendar year */
	year: number;
	/** Month (1-12) */
	month: number;
	/** Day of month (1-31) */
	day: number;
	/** Hour (0-23) */
	hour: number;
	/** Minute (0-59) */
	minute: number;
}

/**
 * Parses an Open-Meteo calendar date string ("YYYY-MM-DD") into a Date that
 * represents the same calendar day regardless of the server's local timezone.
 * The returned Date is anchored at 12:00 UTC to avoid date-boundary issues.
 *
 * @param dateStr - Calendar date in the format "YYYY-MM-DD"
 * @returns Date anchored at UTC noon of the given calendar day
 */
export function parseCalendarDate(dateStr: string): Date {
	if (typeof dateStr !== 'string' || dateStr.length === 0) {
		return new Date(NaN);
	}
	const [year, month, day] = dateStr.split('-').map(Number);
	return new Date(Date.UTC(year, month - 1, day, 12, 0, 0, 0));
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
	const key = `${timeZone}|${options.year}|${options.month}|${options.day}|${options.hour}|${options.minute}|${options.second ?? ''}`;
	let formatter = formatterCache.get(key);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat('en-US', { timeZone, ...options });
		formatterCache.set(key, formatter);
	}
	return formatter;
}

function formatToPartsMap(date: Date, timeZone: string, options: Intl.DateTimeFormatOptions): Record<string, number> {
	const parts = getFormatter(timeZone, options).formatToParts(date);
	const map: Record<string, number> = {};
	for (const part of parts) {
		if (part.type !== 'literal') {
			map[part.type] = Number(part.value);
		}
	}
	return map;
}

/**
 * Returns the wall-clock date/time components of an instant in the given
 * IANA timezone.
 *
 * @param date - The instant to convert
 * @param timeZone - IANA timezone name, e.g. "Europe/Berlin"
 * @returns Wall-clock components in the given timezone
 */
export function getZonedDateTimeParts(date: Date, timeZone: string): WallClockParts {
	const map = formatToPartsMap(date, timeZone, {
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: 'numeric',
		minute: 'numeric',
		hourCycle: 'h23',
	});
	return { year: map.year, month: map.month, day: map.day, hour: map.hour, minute: map.minute };
}

/**
 * Returns the calendar date ("YYYY-MM-DD") of the given instant in the given
 * IANA timezone.
 *
 * @param date - The instant to convert
 * @param timeZone - IANA timezone name
 * @returns Calendar date in the format "YYYY-MM-DD"
 */
export function getDateKeyInTimeZone(date: Date, timeZone: string): string {
	const p = getZonedDateTimeParts(date, timeZone);
	return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/**
 * Returns the UTC offset (in milliseconds) of the given IANA timezone at the
 * given UTC instant. Positive values mean the timezone is ahead of UTC.
 *
 * @param timeZone - IANA timezone name
 * @param utcMs - UTC instant in milliseconds
 * @returns Offset in milliseconds
 */
export function getTimeZoneOffsetMs(timeZone: string, utcMs: number): number {
	const map = formatToPartsMap(new Date(utcMs), timeZone, {
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: 'numeric',
		minute: 'numeric',
		second: 'numeric',
		hourCycle: 'h23',
	});
	const asUtc = Date.UTC(map.year, map.month - 1, map.day, map.hour, map.minute, map.second);
	return asUtc - utcMs;
}

function wallClockMatches(
	utcMs: number,
	timeZone: string,
	year: number,
	month: number,
	day: number,
	hour: number,
	minute: number,
): boolean {
	const p = getZonedDateTimeParts(new Date(utcMs), timeZone);
	return p.year === year && p.month === month && p.day === day && p.hour === hour && p.minute === minute;
}

/**
 * Converts a local wall-clock time string ("YYYY-MM-DDTHH:MM") in the given
 * IANA timezone into a Unix timestamp (milliseconds since epoch).
 *
 * DST transitions are handled: the offset is resolved against the actual
 * instant and verified against the requested wall-clock time.
 *
 * @param dateStr - Local wall-clock time, e.g. "2026-12-29T14:00"
 * @param timeZone - IANA timezone name the wall-clock time refers to
 * @returns Unix timestamp in milliseconds (absolute instant)
 */
export function zonedTimeToUtcMs(dateStr: string, timeZone: string): number {
	const [datePart, timePart] = dateStr.split('T');
	const [year, month, day] = datePart.split('-').map(Number);
	const [hour, minute] = (timePart || '00:00').split(':').map(Number);

	// First guess: treat the wall-clock time as UTC.
	const asUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
	const offset1 = getTimeZoneOffsetMs(timeZone, asUtc);
	const candidate1 = asUtc - offset1;

	const offset2 = getTimeZoneOffsetMs(timeZone, candidate1);
	if (offset1 === offset2) {
		return candidate1;
	}

	// The offset changed at a DST boundary; pick the candidate that actually
	// formats back to the requested wall-clock time.
	const candidate2 = asUtc - offset2;
	if (wallClockMatches(candidate2, timeZone, year, month, day, hour, minute)) {
		return candidate2;
	}
	if (wallClockMatches(candidate1, timeZone, year, month, day, hour, minute)) {
		return candidate1;
	}
	// Non-existent wall-clock time (DST spring-forward gap): best-effort fallback.
	return candidate2;
}

/**
 * Returns the calendar date keys ("YYYY-MM-DD") for a forecast starting at the
 * location's local "today" (in the given timezone) for the requested number of
 * days.
 *
 * @param now - Current instant
 * @param timeZone - IANA timezone name of the location
 * @param days - Number of days
 * @returns Array of calendar date keys, starting with the location's today
 */
export function getForecastDateKeys(now: Date, timeZone: string, days: number): string[] {
	const todayKey = getDateKeyInTimeZone(now, timeZone);
	const [year, month, day] = todayKey.split('-').map(Number);
	const keys: string[] = [];
	for (let i = 0; i < days; i++) {
		const d = new Date(Date.UTC(year, month - 1, day + i));
		keys.push(
			`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`,
		);
	}
	return keys;
}
