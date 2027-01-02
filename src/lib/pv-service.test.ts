// Tests of the forecast states written by the PV service, with an in-memory adapter and a stubbed API.
import * as assert from 'node:assert';
import { parseForecast } from '@iobroker/adapter-core/forecast';
import { PVService } from './pv-service';

declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => Promise<void>): void;

const SUM_ID = 'pv-forecast.summary.forecast.power';

function createService(names: string[]): {
	service: any;
	states: Map<string, any>;
	objects: Map<string, any>;
	logs: string[];
	responses: Record<string, any>;
} {
	const states = new Map<string, any>();
	const objects = new Map<string, any>();
	const logs: string[] = [];
	const log = (level: string) => (text: string) => void logs.push(`${level}: ${text}`);
	const setState = (id: string, state: any, ack?: boolean): Promise<void> => {
		states.set(id, state !== null && typeof state === 'object' ? state : { val: state, ack });
		return Promise.resolve();
	};
	const adapter = {
		namespace: 'open-meteo-weather.0',
		language: 'en',
		log: { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') },
		config: {
			forecastDays_pv: 1,
			pv_forecastHours: 1,
			pv_updateInterval: 60,
			pv_locations: names.map(name => ({ name, pv_latitude: 52, pv_longitude: 13, kwp: '2' })),
		},
		getStateAsync: (id: string) => Promise.resolve(states.get(id)),
		setState,
		setStateAsync: setState,
		getObjectAsync: (id: string) => Promise.resolve(objects.get(id)),
		setObjectNotExistsAsync: (id: string, obj: any) => {
			if (!objects.has(id)) {
				objects.set(id, obj);
			}
			return Promise.resolve();
		},
		extendObjectAsync: (id: string, obj: any) => {
			const old = objects.get(id);
			objects.set(id, {
				...old,
				...obj,
				common: { ...old?.common, ...obj.common },
				native: { ...old?.native, ...obj.native },
			});
			return Promise.resolve();
		},
		getAdapterObjectsAsync: () =>
			Promise.resolve(Object.fromEntries([...objects].map(([id, obj]) => [`open-meteo-weather.0.${id}`, obj]))),
		delObjectAsync: (id: string) => {
			for (const key of [...objects.keys()]) {
				if (key === id || key.startsWith(`${id}.`)) {
					objects.delete(key);
					states.delete(key);
				}
			}
			return Promise.resolve();
		},
	};
	const responses: Record<string, any> = Object.fromEntries(names.map(name => [name, createResponse(100)]));
	const service: any = new PVService(adapter);
	service.apiCaller = {
		fetchForecastData: async (location: { name: string }) => {
			const response = await Promise.resolve(responses[location.name]);
			if (response instanceof Error) {
				throw response;
			}
			return response;
		},
	};
	return { service, states, objects, logs, responses };
}

function createResponse(irradiance: number): any {
	const series = {
		time: ['2026-12-29T12:00', '2026-12-29T12:15'],
		global_tilted_irradiance: [irradiance, irradiance],
		temperature_2m: [5, 5],
		wind_speed_10m: [5, 5],
		sunshine_duration: [0, 0],
		cloud_cover: [0, 0],
	};
	return { timezone: 'Europe/Berlin', utc_offset_seconds: 3600, hourly: series, minutely_15: series };
}

const read = (states: Map<string, any>, id: string): ReturnType<typeof parseForecast> =>
	parseForecast(states.get(id)?.val);

describe('PVService forecast states', () => {
	it('writes a forecast per location and for the sum, without any of the optional states enabled', async () => {
		const { service, states, objects, responses } = createService(['East', 'West']);
		responses.West = createResponse(50);
		await service.createStatesForLocations();
		await service.updateAllLocations();

		const east = read(states, 'pv-forecast.East.forecast.power');
		const sum = read(states, SUM_ID);
		assert.strictEqual(east.unit, 'W');
		assert.deepStrictEqual(east.points[0], {
			start: Date.UTC(2026, 11, 29, 10, 45),
			end: Date.UTC(2026, 11, 29, 11, 0),
			value: 200,
		});
		assert.deepStrictEqual(
			sum.points.map(p => p.value),
			[300, 300],
		);
		assert.ok(sum.expiresAt > sum.issuedAt);
		for (const id of ['pv-forecast.summary', 'pv-forecast.summary.forecast', 'pv-forecast.East.forecast']) {
			assert.ok(objects.has(id), `${id} must exist`);
		}
		assert.strictEqual(objects.get(SUM_ID).common.role, 'json.forecast');
	});

	it('writes the sum for a single location too', async () => {
		const { service, states } = createService(['Roof']);
		await service.updateAllLocations();
		assert.deepStrictEqual(read(states, SUM_ID).points, read(states, 'pv-forecast.Roof.forecast.power').points);
	});

	it('keeps the previous sum if one location fails, so it expires instead of becoming too low', async () => {
		const { service, states, responses } = createService(['East', 'West']);
		await service.updateAllLocations();
		const before = states.get(SUM_ID).val;
		responses.West = new Error('timeout');
		await service.updateAllLocations();
		assert.strictEqual(states.get(SUM_ID).val, before);
	});

	it('still updates the other states if the response has no 15-minute values', async () => {
		const { service, states, responses, logs } = createService(['Roof']);
		delete responses.Roof.minutely_15;
		const ok = await service.updateAllLocations();
		assert.strictEqual(ok, true, logs.join('\n'));
		assert.strictEqual(states.has('pv-forecast.Roof.forecast.power'), false);
		assert.strictEqual(states.has(SUM_ID), false);
		assert.ok(states.has('pv-forecast.Roof.daily-forecast.day0.Peak_day'));
		assert.deepStrictEqual(
			logs.filter(l => l.startsWith('error')),
			[],
		);
	});

	it('still updates the other states if the forecast cannot be stored', async () => {
		const { service, states, responses, logs } = createService(['Roof']);
		// Two equal time stamps overlap and are rejected by adapter-core
		responses.Roof.minutely_15 = { ...responses.Roof.minutely_15, time: ['2026-12-29T12:00', '2026-12-29T12:00'] };
		const ok = await service.updateAllLocations();
		assert.strictEqual(ok, true, logs.join('\n'));
		assert.ok(states.has('pv-forecast.Roof.daily-forecast.day0.Peak_day'));
		assert.ok(logs.some(l => l.startsWith('warn') && l.includes('pv-forecast.Roof.forecast.power')));
	});

	it('does not overwrite the forecast of a location named "summary" with the sum', async () => {
		const { service, states, logs } = createService(['summary', 'West']);
		await service.createStatesForLocations();
		await service.updateAllLocations();
		assert.deepStrictEqual(
			read(states, SUM_ID).points.map(p => p.value),
			[200, 200],
		);
		assert.ok(logs.some(l => l.startsWith('warn') && l.includes('summary')));
	});

	it('keeps the sum during the cleanup at the start, but removes deleted locations', async () => {
		const { service, states, objects } = createService(['East']);
		await service.createStatesForLocations();
		await service.updateAllLocations();
		objects.set('pv-forecast.Old', { type: 'device' });
		objects.set('pv-forecast.Old.forecast.power', { type: 'state' });
		await service.cleanupStaleObjects();
		assert.ok(states.has(SUM_ID));
		assert.ok(objects.has('pv-forecast.summary'));
		assert.strictEqual(objects.has('pv-forecast.Old.forecast.power'), false);
	});

	it('removes the other states of a former location named "summary" during the cleanup', async () => {
		const { service, objects } = createService(['summary', 'East']);
		await service.createStatesForLocations();
		await service.updateAllLocations();
		assert.ok(objects.has('pv-forecast.summary.hourly-forecast'));

		service.adapter.config.pv_locations.shift();
		await service.cleanupStaleObjects();
		assert.deepStrictEqual([...objects.keys()].filter(id => id.startsWith('pv-forecast.summary')).sort(), [
			'pv-forecast.summary',
			'pv-forecast.summary.forecast',
			SUM_ID,
		]);
	});

	it('names the folder after the location if a location is named "summary"', async () => {
		const { service, objects } = createService(['summary']);
		await service.createStatesForLocations();
		assert.strictEqual(objects.get('pv-forecast.summary').common.name, 'summary');

		service.adapter.config.pv_locations[0].name = 'East';
		await service.createStatesForLocations();
		assert.strictEqual(objects.get('pv-forecast.summary').common.name.en, 'Sum of all locations');
	});

	for (const [change, apply] of Object.entries<(locations: any[]) => void>({
		'a location was added': locations => locations.push({ ...locations[0], name: 'Broken' }),
		'a location was removed': locations => locations.shift(),
		'the peak power was changed': locations => (locations[0].kwp = '5'),
	})) {
		it(`drops the previous sum if ${change} and the next update fails`, async () => {
			const { service, states, responses } = createService(['East', 'West']);
			await service.createStatesForLocations();
			await service.updateAllLocations();
			assert.strictEqual(read(states, SUM_ID).points[0].value, 400);

			apply(service.adapter.config.pv_locations);
			responses.West = new Error('timeout');
			responses.Broken = new Error('bad request');
			await service.createStatesForLocations();
			await service.updateAllLocations();
			assert.strictEqual(states.get(SUM_ID).val, null);
		});
	}

	it('keeps the previous sum after a restart with the same locations', async () => {
		const { service, states } = createService(['East', 'West']);
		await service.createStatesForLocations();
		await service.updateAllLocations();
		const before = states.get(SUM_ID).val;
		await service.createStatesForLocations();
		assert.strictEqual(states.get(SUM_ID).val, before);
	});

	it('writes no forecast of 0 W if the peak power is invalid, neither for the location nor for the sum', async () => {
		for (const kwp of ['', 'abc', null, undefined, -1]) {
			const { service, states, logs } = createService(['East', 'West']);
			service.adapter.config.pv_locations[0].kwp = kwp;
			await service.createStatesForLocations();
			await service.updateAllLocations();
			await service.updateAllLocations();
			assert.strictEqual(states.has('pv-forecast.East.forecast.power'), false, String(kwp));
			assert.strictEqual(states.has(SUM_ID), false, String(kwp));
			assert.ok(states.has('pv-forecast.West.forecast.power'));
			assert.strictEqual(logs.filter(l => l.startsWith('warn') && l.includes('East')).length, 1, String(kwp));
		}
	});

	it('warns only once about the same forecast, and again after it worked in between', async () => {
		const { service, responses, logs } = createService(['Roof']);
		const good = responses.Roof;
		const time = ['2026-12-29T12:00', '2026-12-29T12:00'];
		const bad = { ...good, minutely_15: { ...good.minutely_15, time } };
		const warnings = (): number =>
			logs.filter(l => l.startsWith('warn') && l.includes('pv-forecast.Roof.forecast.power')).length;
		responses.Roof = bad;
		await service.updateAllLocations();
		await service.updateAllLocations();
		assert.strictEqual(warnings(), 1);
		responses.Roof = good;
		await service.updateAllLocations();
		responses.Roof = bad;
		await service.updateAllLocations();
		assert.strictEqual(warnings(), 2);
	});
});
