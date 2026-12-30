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
var timezone_exports = {};
__export(timezone_exports, {
  getDateKeyInTimeZone: () => getDateKeyInTimeZone,
  getForecastDateKeys: () => getForecastDateKeys,
  getTimeZoneOffsetMs: () => getTimeZoneOffsetMs,
  getZonedDateTimeParts: () => getZonedDateTimeParts,
  parseCalendarDate: () => parseCalendarDate,
  zonedTimeToUtcMs: () => zonedTimeToUtcMs
});
module.exports = __toCommonJS(timezone_exports);
function parseCalendarDate(dateStr) {
  if (typeof dateStr !== "string" || dateStr.length === 0) {
    return /* @__PURE__ */ new Date(NaN);
  }
  const [year, month, day] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day, 12, 0, 0, 0));
}
const formatterCache = /* @__PURE__ */ new Map();
function getFormatter(timeZone, options) {
  const key = `${timeZone}|${options.year}|${options.month}|${options.day}|${options.hour}|${options.minute}|${options.second ?? ""}`;
  let formatter = formatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", { timeZone, ...options });
    formatterCache.set(key, formatter);
  }
  return formatter;
}
function formatToPartsMap(date, timeZone, options) {
  const parts = getFormatter(timeZone, options).formatToParts(date);
  const map = {};
  for (const part of parts) {
    if (part.type !== "literal") {
      map[part.type] = Number(part.value);
    }
  }
  return map;
}
function getZonedDateTimeParts(date, timeZone) {
  const map = formatToPartsMap(date, timeZone, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23"
  });
  return { year: map.year, month: map.month, day: map.day, hour: map.hour, minute: map.minute };
}
function getDateKeyInTimeZone(date, timeZone) {
  const p = getZonedDateTimeParts(date, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}
function getTimeZoneOffsetMs(timeZone, utcMs) {
  const map = formatToPartsMap(new Date(utcMs), timeZone, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    hourCycle: "h23"
  });
  const asUtc = Date.UTC(map.year, map.month - 1, map.day, map.hour, map.minute, map.second);
  return asUtc - utcMs;
}
function wallClockMatches(utcMs, timeZone, year, month, day, hour, minute) {
  const p = getZonedDateTimeParts(new Date(utcMs), timeZone);
  return p.year === year && p.month === month && p.day === day && p.hour === hour && p.minute === minute;
}
function zonedTimeToUtcMs(dateStr, timeZone) {
  const [datePart, timePart] = dateStr.split("T");
  const [year, month, day] = datePart.split("-").map(Number);
  const [hour, minute] = (timePart || "00:00").split(":").map(Number);
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  const offset1 = getTimeZoneOffsetMs(timeZone, asUtc);
  const candidate1 = asUtc - offset1;
  const offset2 = getTimeZoneOffsetMs(timeZone, candidate1);
  if (offset1 === offset2) {
    return candidate1;
  }
  const candidate2 = asUtc - offset2;
  if (wallClockMatches(candidate2, timeZone, year, month, day, hour, minute)) {
    return candidate2;
  }
  if (wallClockMatches(candidate1, timeZone, year, month, day, hour, minute)) {
    return candidate1;
  }
  return candidate2;
}
function getForecastDateKeys(now, timeZone, days) {
  const todayKey = getDateKeyInTimeZone(now, timeZone);
  const [year, month, day] = todayKey.split("-").map(Number);
  const keys = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(Date.UTC(year, month - 1, day + i));
    keys.push(
      `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`
    );
  }
  return keys;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  getDateKeyInTimeZone,
  getForecastDateKeys,
  getTimeZoneOffsetMs,
  getZonedDateTimeParts,
  parseCalendarDate,
  zonedTimeToUtcMs
});
//# sourceMappingURL=timezone.js.map
