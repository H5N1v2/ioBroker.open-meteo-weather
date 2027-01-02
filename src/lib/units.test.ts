// Unit tests for the imperial unit conversions and unit labels.
import * as assert from 'node:assert';
import { unitMapMetric, unitMapImperial, convertToImperialUnits, getSnowfallLineOffset } from './units';

declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => void): void;

describe('units.convertToImperialUnits', () => {
	it('converts pressure from hPa to inHg in current, hourly and daily data', () => {
		const data = {
			current: { pressure_msl: 1013.25, temperature_2m: 50 },
			hourly: { pressure_msl: [1000, 992.7] },
			daily: { pressure_msl_mean: [1013.1, 1007.3] },
		};
		convertToImperialUnits(data);
		assert.strictEqual(data.current.pressure_msl, 29.92);
		assert.strictEqual(data.current.temperature_2m, 50);
		assert.deepStrictEqual(data.hourly.pressure_msl, [29.53, 29.31]);
		assert.deepStrictEqual(data.daily.pressure_msl_mean, [29.92, 29.75]);
	});

	it('converts snow depth from feet (as delivered by the API in imperial mode) to inch', () => {
		// 0.4 m = 1.312 ft, which equals 15.74 inch
		const data = { hourly: { snow_depth: [1.312, 0, 2.625] } };
		convertToImperialUnits(data);
		assert.deepStrictEqual(data.hourly.snow_depth, [15.74, 0, 31.5]);
	});

	it('keeps null and non-numeric values unchanged', () => {
		const data = {
			current: { pressure_msl: null },
			hourly: { pressure_msl: [null, 1000], snow_depth: [null, 'x'] },
		};
		convertToImperialUnits(data);
		assert.strictEqual(data.current.pressure_msl, null);
		assert.deepStrictEqual(data.hourly.pressure_msl, [null, 29.53]);
		assert.deepStrictEqual(data.hourly.snow_depth, [null, 'x']);
	});

	it('does not touch values that the API already returns in imperial units', () => {
		const data = {
			hourly: { snowfall_height: [5314.961], freezing_level_height: [8759.843], snowfall: [0.5] },
			minutely_15: { visibility: [9776.903], snowfall_height: [5314.961] },
		};
		const before = JSON.stringify(data);
		convertToImperialUnits(data);
		assert.strictEqual(JSON.stringify(data), before);
	});

	it('ignores missing sections and invalid input', () => {
		assert.doesNotThrow(() => convertToImperialUnits(undefined));
		assert.doesNotThrow(() => convertToImperialUnits({}));
		assert.doesNotThrow(() => convertToImperialUnits({ current: { temperature_2m: 50 } }));
	});
});

describe('units.getSnowfallLineOffset', () => {
	it('returns 300 m in metric mode', () => {
		assert.strictEqual(getSnowfallLineOffset(false), 300);
	});

	it('returns the equivalent of 300 m in feet in imperial mode', () => {
		assert.ok(Math.abs(getSnowfallLineOffset(true) - 300 * 3.280839895) < 0.01);
	});
});

describe('units labels', () => {
	it('labels pressure and snow depth in imperial units', () => {
		assert.strictEqual(unitMapImperial.pressure, 'inHg');
		assert.strictEqual(unitMapImperial.snow_depth, 'inch');
	});

	it('labels heights and visibility in ft in imperial mode (as delivered by the API)', () => {
		assert.strictEqual(unitMapImperial.visibility, 'ft');
		assert.strictEqual(unitMapImperial.freezing_level_height, 'ft');
		assert.strictEqual(unitMapImperial.snowfall_height, 'ft');
	});

	it('labels snowfall in inch in imperial mode (as delivered by the API)', () => {
		assert.strictEqual(unitMapImperial.snowfall, 'inch');
	});

	it('keeps the metric labels unchanged', () => {
		assert.strictEqual(unitMapMetric.pressure, 'hPa');
		assert.strictEqual(unitMapMetric.snow_depth, 'm');
		assert.strictEqual(unitMapMetric.visibility, 'm');
		assert.strictEqual(unitMapMetric.snowfall, 'cm');
		assert.strictEqual(unitMapMetric.snowfall_height, 'm');
	});
});
