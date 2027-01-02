// ./lib/units.ts

export const unitMapMetric: Record<string, string> = {
	temperature: '°C',
	humidity: '%',
	precipitation_probability: '%',
	precipitation: 'mm',
	snowfall_height: 'm',
	rain: 'mm',
	precipitation_sum: 'mm',
	et0_fao: 'mm',
	wind_speed: 'km/h',
	wind_gusts: 'km/h',
	freezing_level_height: 'm',
	pm: 'µg/m³',
	dust: 'µg/m³',
	carbon_monoxide: 'µg/m³',
	nitrogen_dioxide: 'µg/m³',
	ozone: 'µg/m³',
	cloud: '%',
	wind_direction: '°',
	dew_point: '°C',
	pressure: 'hPa',
	sunshine: 'h',
	snowfall: 'cm',
	showers: 'mm',
	showers_sum: 'mm',
	snow_depth: 'm',
	alder_pollen: 'grains/m³',
	birch_pollen: 'grains/m³',
	grass_pollen: 'grains/m³',
	mugwort_pollen: 'grains/m³',
	ragweed_pollen: 'grains/m³',
	olive_pollen: 'grains/m³',
	global_tilted_irradiance: 'W/m²',
	cape: 'J/kg',
	lightning_potential: 'J/kg',
	visibility: 'm',
	shortwave_radiation: 'W/m²',
	direct_radiation: 'W/m²',
	diffuse_radiation: 'W/m²',
};

export const unitMapImperial: Record<string, string> = {
	temperature: '°F',
	humidity: '%',
	precipitation_probability: '%',
	precipitation: 'inch',
	snowfall_height: 'ft',
	precipitation_sum: 'inch',
	et0_fao: 'inch',
	rain: 'inch',
	wind_speed: 'mph',
	wind_gusts: 'mph',
	freezing_level_height: 'ft',
	pm: 'µg/m³',
	dust: 'µg/m³',
	carbon_monoxide: 'µg/m³',
	nitrogen_dioxide: 'µg/m³',
	ozone: 'µg/m³',
	cloud: '%',
	wind_direction: '°',
	dew_point: '°F',
	pressure: 'inHg',
	sunshine: 'h',
	snowfall: 'inch',
	showers: 'inch',
	showers_sum: 'inch',
	snow_depth: 'inch',
	global_tilted_irradiance: 'W/m²',
	cape: 'J/kg',
	lightning_potential: 'J/kg',
	visibility: 'ft',
	shortwave_radiation: 'W/m²',
	direct_radiation: 'W/m²',
	diffuse_radiation: 'W/m²',
};

export const unitTranslations: Record<string, Record<string, string>> = {
	de: {
		'grains/m³': 'Körner/m³',
		'grains/m3': 'Körner/m³',
	},
	en: {
		'grains/m³': 'grains/m³',
		'grains/m3': 'grains/m3',
	},
	pl: {
		'grains/m³': 'ziaren/m³',
		'grains/m3': 'ziaren/m3',
	},
	uk: {
		'grains/m³': 'зерна/m³',
		'grains/m3': 'зерна/m3',
	},
	pt: {
		'grains/m³': 'grãos/m³',
		'grains/m3': 'grãos/m3',
	},
	zh: {
		'grains/m³': '颗/立方米',
		'grains/m3': '颗/立方米',
	},
	cn: {
		'grains/m³': '颗/立方米',
		'grains/m3': '颗/立方米',
	},
	ru: {
		'grains/m³': 'зерна/m³',
		'grains/m3': 'зерна/m3',
	},
	fr: {
		'grains/m³': 'grains/m³',
		'grains/m3': 'grains/m3',
	},
	it: {
		'grains/m³': 'grani/m³',
		'grains/m3': 'grani/m3',
	},
	nl: {
		'grains/m³': 'korrels/m³',
		'grains/m3': 'korrels/m3',
	},
	es: {
		'grains/m³': 'granos/m³',
		'grains/m3': 'granos/m3',
	},
};

/**
 * Conversions applied to Open-Meteo values in imperial mode.
 *
 * With `temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch`
 * the Open-Meteo forecast API already returns temperatures in °F, wind speeds in
 * mph, precipitation amounts (including snowfall) in inch and heights/visibility
 * in ft. Two variables do not match the imperial labels of this adapter:
 * - `pressure_msl` / `pressure_msl_mean` are always returned in hPa, but are labelled `inHg`.
 * - `snow_depth` is returned in ft, but is labelled `inch`.
 */
const HPA_TO_INHG = 0.0295299830714;
const FEET_TO_INCHES = 12;

/** Variables that are delivered in hPa and displayed in inHg in imperial mode. */
const IMPERIAL_PRESSURE_KEYS = ['pressure_msl', 'pressure_msl_mean'];

function convertValue(value: unknown, factor: number, decimals: number): unknown {
	if (typeof value !== 'number' || !Number.isFinite(value)) {
		return value;
	}
	return parseFloat((value * factor).toFixed(decimals));
}

function convertSeries(container: unknown, key: string, factor: number, decimals: number): void {
	if (!container || typeof container !== 'object') {
		return;
	}
	const series = container as Record<string, unknown>;
	const values = series[key];
	if (Array.isArray(values)) {
		series[key] = values.map(value => convertValue(value, factor, decimals));
	} else if (key in series) {
		series[key] = convertValue(values, factor, decimals);
	}
}

/**
 * Converts the pressure values (hPa → inHg) and the snow depth (ft → inch) of an
 * Open-Meteo forecast response in place so that they match the imperial units.
 * Only call this in imperial mode; null and non-numeric values stay unchanged.
 *
 * @param data - Forecast response (`current`, `hourly`, `daily`, `minutely_15`)
 */
export function convertToImperialUnits(data: unknown): void {
	if (!data || typeof data !== 'object') {
		return;
	}
	const response = data as Record<string, unknown>;
	for (const section of ['current', 'hourly', 'daily', 'minutely_15']) {
		for (const key of IMPERIAL_PRESSURE_KEYS) {
			convertSeries(response[section], key, HPA_TO_INHG, 2);
		}
	}
	convertSeries(response.hourly, 'snow_depth', FEET_TO_INCHES, 2);
}

/**
 * Offset between the freezing level and the snowfall line (about 300 m),
 * expressed in the unit in which the API returns heights: meters in metric
 * mode, feet in imperial mode.
 *
 * @param isImperial - Whether imperial units are configured
 * @returns 300 (m) or 984.25 (ft)
 */
export function getSnowfallLineOffset(isImperial: boolean): number {
	return isImperial ? 984.25 : 300;
}
