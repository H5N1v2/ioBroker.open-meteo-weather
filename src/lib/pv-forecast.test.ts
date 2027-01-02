// Unit tests for the PV power forecast in the common format of @iobroker/adapter-core.
import * as assert from 'node:assert';
import type { OpenMeteoMinutelyData } from './pv-api';
import { buildPowerPoints, getForecastExpiry, parsePeakPower, sumPowerPoints } from './pv-forecast';

declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;

const MINUTE = 60_000;
const utc = (text: string): number => Date.parse(`${text}Z`);

describe('pv-forecast.buildPowerPoints', () => {
	it('uses the time stamp as the end of the 15-minute interval', () => {
		const points = buildPowerPoints(
			{ time: ['2026-12-29T12:00', '2026-12-29T12:15'], global_tilted_irradiance: [100.4, 200] },
			3600,
			2.5,
		);
		assert.deepStrictEqual(points, [
			{ start: utc('2026-12-29T10:45'), end: utc('2026-12-29T11:00'), value: 251 },
			{ start: utc('2026-12-29T11:00'), end: utc('2026-12-29T11:15'), value: 500 },
		]);
	});

	it('leaves out intervals without a usable value instead of filling them with 0', () => {
		const time = ['2026-12-29T12:00', '2026-12-29T12:15', '2026-12-29T12:30', '2026-12-29T12:45', '', 'invalid'];
		const values = [0, null, NaN, undefined, 100, 100] as unknown as number[];
		const points = buildPowerPoints({ time, global_tilted_irradiance: values }, 0, 1);
		assert.deepStrictEqual(points, [{ start: utc('2026-12-29T11:45'), end: utc('2026-12-29T12:00'), value: 0 }]);
	});

	it('keeps the intervals contiguous across a DST change, because Open-Meteo uses one UTC offset per response', () => {
		const time: string[] = [];
		for (let t = utc('2026-10-25T00:00'); t < utc('2026-10-25T06:00'); t += 15 * MINUTE) {
			time.push(new Date(t).toISOString().slice(0, 16));
		}
		const points = buildPowerPoints({ time, global_tilted_irradiance: time.map(() => 1) }, 7200, 1);
		assert.strictEqual(points.length, 24);
		assert.strictEqual(points[0].end, utc('2026-10-24T22:00'));
		assert.ok(points.every((p, i) => i === 0 || p.start === points[i - 1].end));
	});

	it('returns no intervals for missing or incomplete data', () => {
		const data = { time: ['2026-12-29T12:00'], global_tilted_irradiance: [100] };
		assert.deepStrictEqual(buildPowerPoints(undefined, 0, 1), []);
		assert.deepStrictEqual(buildPowerPoints({ time: data.time } as OpenMeteoMinutelyData, 0, 1), []);
		assert.deepStrictEqual(buildPowerPoints(data, undefined, 1), []);
		assert.deepStrictEqual(buildPowerPoints(data, NaN, 1), []);
	});

	it('returns no intervals instead of throwing if the API returns something other than arrays', () => {
		for (const [time, values] of [
			['2026-12-29T12:00', [100]],
			[{}, [100]],
			[['2026-12-29T12:00'], '100'],
			[['2026-12-29T12:00'], {}],
		]) {
			const data = { time, global_tilted_irradiance: values } as unknown as OpenMeteoMinutelyData;
			assert.deepStrictEqual(buildPowerPoints(data, 0, 1), []);
		}
	});

	it('returns no intervals for an invalid peak power, but 0 W for 0 kWp', () => {
		const data = { time: ['2026-12-29T12:00'], global_tilted_irradiance: [100] };
		assert.deepStrictEqual(buildPowerPoints(data, 0, NaN), []);
		assert.strictEqual(buildPowerPoints(data, 0, 0)[0].value, 0);
	});
});

describe('pv-forecast.parsePeakPower', () => {
	it('accepts numbers and texts with a comma or a point', () => {
		assert.strictEqual(parsePeakPower(9.8), 9.8);
		assert.strictEqual(parsePeakPower('9,8'), 9.8);
		assert.strictEqual(parsePeakPower('9.8'), 9.8);
		assert.strictEqual(parsePeakPower(0), 0);
	});

	it('returns NaN for a missing, invalid or negative value', () => {
		for (const value of ['', 'abc', null, undefined, NaN, Infinity, -1, '-1', {}]) {
			assert.ok(Number.isNaN(parsePeakPower(value)), JSON.stringify(value));
		}
	});
});

describe('pv-forecast.sumPowerPoints', () => {
	const point = (start: number, value: number): { start: number; end: number; value: number } => ({
		start,
		end: start + 1,
		value,
	});

	it('contains only the intervals for which every location has a value', () => {
		const sum = sumPowerPoints([
			[point(1, 10), point(2, 20), point(3, 30)],
			[point(2, 5), point(3, 0), point(4, 7)],
		]);
		assert.deepStrictEqual(sum, [point(2, 25), point(3, 30)]);
	});

	it('returns the values of a single location unchanged', () => {
		assert.deepStrictEqual(sumPowerPoints([[point(1, 10)]]), [point(1, 10)]);
	});

	it('is empty without locations or if one location has no values', () => {
		assert.deepStrictEqual(sumPowerPoints([]), []);
		assert.deepStrictEqual(sumPowerPoints([[point(1, 10)], []]), []);
	});
});

describe('pv-forecast.getForecastExpiry', () => {
	const issuedAt = utc('2026-12-29T12:02');

	it('outlives one missed update, but not two', () => {
		for (const interval of [15, 30, 60]) {
			for (const configValue of [interval, String(interval)]) {
				const age = getForecastExpiry(issuedAt, configValue) - issuedAt;
				assert.ok(age > 2 * interval * MINUTE, `valid until the second update is due (${interval})`);
				assert.ok(age < 3 * interval * MINUTE, `expired before the third update (${interval})`);
			}
		}
	});

	it('allows two days and the retry if the forecast is updated once before sunrise', () => {
		const hours = (getForecastExpiry(issuedAt, 'sunrise') - issuedAt) / (60 * MINUTE);
		assert.ok(hours > 48.5 && hours < 72, `${hours} h`);
	});

	it('uses the default interval of 60 minutes for a missing or invalid setting', () => {
		const expected = getForecastExpiry(issuedAt, 60);
		for (const configValue of [undefined, null, '', 0, -15, 'abc']) {
			assert.strictEqual(getForecastExpiry(issuedAt, configValue), expected, String(configValue));
		}
	});
});
