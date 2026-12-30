// Unit tests for the timezone-independent date/time helpers used by the
// weather and PV forecast processing.
//
// Root cause of the fixed bug: `new Date("2026-12-29")` is UTC midnight and
// `toLocaleDateString()` without an explicit `timeZone` formats in the server
// timezone, which shifts the calendar day in negative UTC timezones.
import * as assert from 'node:assert';
import {
	parseCalendarDate,
	getDateKeyInTimeZone,
	getZonedDateTimeParts,
	zonedTimeToUtcMs,
	getForecastDateKeys,
} from './timezone';

declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;

function withServerTimeZone(tz: string, fn: () => void): void {
	const original = process.env.TZ;
	try {
		process.env.TZ = tz;
		fn();
	} finally {
		if (original === undefined) {
			delete process.env.TZ;
		} else {
			process.env.TZ = original;
		}
	}
}

describe('timezone.parseCalendarDate', () => {
	it('keeps the calendar date and weekday of 2026-12-29 in any server timezone', () => {
		for (const tz of ['America/Los_Angeles', 'Europe/Berlin', 'UTC', 'Pacific/Kiritimati']) {
			withServerTimeZone(tz, () => {
				const date = parseCalendarDate('2026-12-29');
				assert.strictEqual(date.getUTCDay(), 2, `2026-12-29 must stay a Tuesday (TZ=${tz})`);
				assert.strictEqual(
					date.toLocaleDateString('de-DE', {
						day: '2-digit',
						month: '2-digit',
						year: 'numeric',
						timeZone: 'UTC',
					}),
					'29.12.2026',
					`formatted date (TZ=${tz})`,
				);
				assert.strictEqual(
					date.toLocaleDateString('de-DE', { weekday: 'long', timeZone: 'UTC' }),
					'Dienstag',
					`weekday name (TZ=${tz})`,
				);
			});
		}
	});

	it('documents the bug that the naive Date formatting shifts the day under a negative UTC timezone', () => {
		withServerTimeZone('America/Los_Angeles', () => {
			// The original buggy implementation:
			const naive = new Date('2026-12-29').toLocaleDateString('de-DE', {
				day: '2-digit',
				month: '2-digit',
				year: 'numeric',
			});
			assert.strictEqual(naive, '28.12.2026');

			const naiveWeekday = new Date('2026-12-29').toLocaleDateString('de-DE', { weekday: 'long' });
			assert.strictEqual(naiveWeekday, 'Montag');

			// The fix:
			const fixed = parseCalendarDate('2026-12-29').toLocaleDateString('de-DE', {
				day: '2-digit',
				month: '2-digit',
				year: 'numeric',
				timeZone: 'UTC',
			});
			assert.strictEqual(fixed, '29.12.2026');
		});
	});

	it('formats the weekday for another date correctly (year rollover)', () => {
		const date = parseCalendarDate('2027-01-01');
		assert.strictEqual(date.toLocaleDateString('de-DE', { weekday: 'long', timeZone: 'UTC' }), 'Freitag');
	});

	it('returns an invalid Date for malformed input instead of throwing', () => {
		assert.ok(Number.isNaN(parseCalendarDate('').getTime()));
		assert.ok(Number.isNaN(parseCalendarDate(undefined as unknown as string).getTime()));
	});
});

describe('timezone.getDateKeyInTimeZone', () => {
	it('returns the local calendar date of the location timezone', () => {
		// 2026-12-30 02:00 UTC:
		// - Berlin (UTC+1) -> 2026-12-30 03:00
		// - Los Angeles (UTC-8) -> 2026-12-29 18:00
		const instant = new Date(Date.UTC(2026, 11, 30, 2, 0, 0));
		assert.strictEqual(getDateKeyInTimeZone(instant, 'Europe/Berlin'), '2026-12-30');
		assert.strictEqual(getDateKeyInTimeZone(instant, 'America/Los_Angeles'), '2026-12-29');
		assert.strictEqual(getDateKeyInTimeZone(instant, 'UTC'), '2026-12-30');
	});
});

describe('timezone.getZonedDateTimeParts', () => {
	it('returns wall-clock parts for the given timezone', () => {
		const instant = new Date(Date.UTC(2026, 11, 30, 2, 0, 0));
		const berlin = getZonedDateTimeParts(instant, 'Europe/Berlin');
		assert.deepStrictEqual(berlin, { year: 2026, month: 12, day: 30, hour: 3, minute: 0 });
		const la = getZonedDateTimeParts(instant, 'America/Los_Angeles');
		assert.deepStrictEqual(la, { year: 2026, month: 12, day: 29, hour: 18, minute: 0 });
	});
});

describe('timezone.getForecastDateKeys', () => {
	it('starts at the location local calendar date, not the server date', () => {
		// 2026-12-30 02:00 UTC -> LA is still 2026-12-29
		const now = new Date(Date.UTC(2026, 11, 30, 2, 0, 0));
		assert.deepStrictEqual(getForecastDateKeys(now, 'Europe/Berlin', 3), [
			'2026-12-30',
			'2026-12-31',
			'2027-01-01',
		]);
		assert.deepStrictEqual(getForecastDateKeys(now, 'America/Los_Angeles', 3), [
			'2026-12-29',
			'2026-12-30',
			'2026-12-31',
		]);
	});
});

describe('timezone.zonedTimeToUtcMs', () => {
	it('converts local wall-clock time in Los Angeles using summer/winter offsets', () => {
		assert.strictEqual(zonedTimeToUtcMs('2026-07-01T12:00', 'America/Los_Angeles'), Date.UTC(2026, 6, 1, 19, 0, 0));
		assert.strictEqual(zonedTimeToUtcMs('2026-01-01T12:00', 'America/Los_Angeles'), Date.UTC(2026, 0, 1, 20, 0, 0));
	});

	it('converts local wall-clock time in Berlin using summer/winter offsets', () => {
		assert.strictEqual(zonedTimeToUtcMs('2026-07-01T12:00', 'Europe/Berlin'), Date.UTC(2026, 6, 1, 10, 0, 0));
		assert.strictEqual(zonedTimeToUtcMs('2026-01-01T12:00', 'Europe/Berlin'), Date.UTC(2026, 0, 1, 11, 0, 0));
	});

	it('handles DST transitions for existing local times', () => {
		// Right before spring-forward (CET, UTC+1)
		assert.strictEqual(zonedTimeToUtcMs('2026-03-29T01:30', 'Europe/Berlin'), Date.UTC(2026, 2, 29, 0, 30, 0));
		// Right after spring-forward (CEST, UTC+2)
		assert.strictEqual(zonedTimeToUtcMs('2026-03-29T03:30', 'Europe/Berlin'), Date.UTC(2026, 2, 29, 1, 30, 0));
		// Before fall-back (CEST, UTC+2)
		assert.strictEqual(zonedTimeToUtcMs('2026-10-25T01:30', 'Europe/Berlin'), Date.UTC(2026, 9, 24, 23, 30, 0));
		// After fall-back (CET, UTC+1)
		assert.strictEqual(zonedTimeToUtcMs('2026-10-25T03:30', 'Europe/Berlin'), Date.UTC(2026, 9, 25, 2, 30, 0));
	});

	it('produces the same absolute timestamp regardless of the server timezone', () => {
		for (const tz of ['Europe/Berlin', 'America/Los_Angeles', 'UTC']) {
			withServerTimeZone(tz, () => {
				assert.strictEqual(
					zonedTimeToUtcMs('2026-12-29T14:00', 'America/Los_Angeles'),
					Date.UTC(2026, 11, 29, 22, 0, 0),
					`absolute timestamp (TZ=${tz})`,
				);
			});
		}
	});
});
