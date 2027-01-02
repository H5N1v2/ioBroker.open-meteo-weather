// Converts the 15-minute values of Open-Meteo into the common forecast format of @iobroker/adapter-core.
import type { ForecastPoint } from '@iobroker/adapter-core/forecast';
import type { OpenMeteoMinutelyData } from './pv-api';

const MINUTE = 60_000;
const INTERVAL = 15 * MINUTE;

/** Expected power of one location */
export interface PowerForecast {
	/** Time at which the forecast was fetched, in ms */
	issuedAt: number;
	/** Expected power per interval in W */
	points: ForecastPoint[];
}

/**
 * Reads the installed peak power from the settings.
 *
 * @param value - Number or text, also with a decimal comma
 * @returns Peak power in kWp, NaN if it is missing, invalid or negative
 */
export function parsePeakPower(value: unknown): number {
	const kwp =
		typeof value === 'string' ? parseFloat(value.replace(',', '.')) : typeof value === 'number' ? value : NaN;
	return Number.isFinite(kwp) && kwp >= 0 ? kwp : NaN;
}

/**
 * Converts the irradiance of one location into the expected power in W per 15-minute interval.
 *
 * Open-Meteo returns the mean of the preceding 15 minutes, so the time stamp is the end of the interval.
 * All times of a response have the same UTC offset, even if the clocks change within the forecast. So the
 * offset of the response is used here and not the time zone: otherwise there would be a gap or an overlap.
 *
 * @param data - 15-minute values of the response
 * @param utcOffsetSeconds - `utc_offset_seconds` of the response
 * @param kwp - Installed peak power of the location in kWp, NaN if it is unknown
 * @returns Sorted intervals; intervals without a value are left out
 */
export function buildPowerPoints(
	data: OpenMeteoMinutelyData | undefined,
	utcOffsetSeconds: number | undefined,
	kwp: number,
): ForecastPoint[] {
	const times = data?.time;
	const irradiance = data?.global_tilted_irradiance;
	if (!Array.isArray(times) || !Array.isArray(irradiance)) {
		return [];
	}
	if (typeof utcOffsetSeconds !== 'number' || !Number.isFinite(utcOffsetSeconds) || !Number.isFinite(kwp)) {
		return [];
	}
	const points: ForecastPoint[] = [];
	times.forEach((time, i) => {
		const end = Date.parse(`${time}Z`) - utcOffsetSeconds * 1000;
		if (Number.isFinite(end) && Number.isFinite(irradiance[i])) {
			points.push({ start: end - INTERVAL, end, value: Math.round(irradiance[i] * kwp) });
		}
	});
	return points;
}

/**
 * Adds up the forecasts of several locations.
 *
 * @param locations - Intervals of each location
 * @returns The intervals for which every location has a value
 */
export function sumPowerPoints(locations: ForecastPoint[][]): ForecastPoint[] {
	if (!locations.length) {
		return [];
	}
	const [first, ...others] = locations.map(points => new Map(points.map(p => [p.start, p])));
	return [...first.values()]
		.filter(p => others.every(other => other.has(p.start)))
		.map(p => ({ ...p, value: others.reduce((sum, other) => sum + other.get(p.start)!.value, p.value) }));
}

/**
 * Returns the time at which a forecast expires: when two updates in a row are missing.
 *
 * @param issuedAt - Time of the forecast in ms
 * @param updateInterval - Setting `pv_updateInterval`: minutes or "sunrise" (once a day)
 * @returns Time stamp in ms
 */
export function getForecastExpiry(issuedAt: number, updateInterval: unknown): number {
	if (updateInterval === 'sunrise') {
		// Two days plus the retry after 30 minutes and the shift of the sunrise
		return issuedAt + 49 * 60 * MINUTE;
	}
	const minutes = Number(updateInterval);
	// 5 minutes of reserve for the time the second update needs
	return issuedAt + (2 * (minutes > 0 ? minutes : 60) + 5) * MINUTE;
}
