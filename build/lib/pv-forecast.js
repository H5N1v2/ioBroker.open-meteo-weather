"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var pv_forecast_exports = {};
__export(pv_forecast_exports, {
  buildPowerPoints: () => buildPowerPoints,
  getForecastExpiry: () => getForecastExpiry,
  parsePeakPower: () => parsePeakPower,
  sumPowerPoints: () => sumPowerPoints
});
module.exports = __toCommonJS(pv_forecast_exports);
const MINUTE = 6e4;
const INTERVAL = 15 * MINUTE;
function parsePeakPower(value) {
  const kwp = typeof value === "string" ? parseFloat(value.replace(",", ".")) : typeof value === "number" ? value : NaN;
  return Number.isFinite(kwp) && kwp >= 0 ? kwp : NaN;
}
function buildPowerPoints(data, utcOffsetSeconds, kwp) {
  const times = data?.time;
  const irradiance = data?.global_tilted_irradiance;
  if (!Array.isArray(times) || !Array.isArray(irradiance)) {
    return [];
  }
  if (typeof utcOffsetSeconds !== "number" || !Number.isFinite(utcOffsetSeconds) || !Number.isFinite(kwp)) {
    return [];
  }
  const points = [];
  times.forEach((time, i) => {
    const end = Date.parse(`${time}Z`) - utcOffsetSeconds * 1e3;
    if (Number.isFinite(end) && Number.isFinite(irradiance[i])) {
      points.push({ start: end - INTERVAL, end, value: Math.round(irradiance[i] * kwp) });
    }
  });
  return points;
}
function sumPowerPoints(locations) {
  if (!locations.length) {
    return [];
  }
  const [first, ...others] = locations.map((points) => new Map(points.map((p) => [p.start, p])));
  return [...first.values()].filter((p) => others.every((other) => other.has(p.start))).map((p) => ({ ...p, value: others.reduce((sum, other) => sum + other.get(p.start).value, p.value) }));
}
function getForecastExpiry(issuedAt, updateInterval) {
  if (updateInterval === "sunrise") {
    return issuedAt + 49 * 60 * MINUTE;
  }
  const minutes = Number(updateInterval);
  return issuedAt + (2 * (minutes > 0 ? minutes : 60) + 5) * MINUTE;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  buildPowerPoints,
  getForecastExpiry,
  parsePeakPower,
  sumPowerPoints
});
//# sourceMappingURL=pv-forecast.js.map
