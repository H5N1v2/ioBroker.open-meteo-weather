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
var units_exports = {};
__export(units_exports, {
  convertToImperialUnits: () => convertToImperialUnits,
  getSnowfallLineOffset: () => getSnowfallLineOffset,
  unitMapImperial: () => unitMapImperial,
  unitMapMetric: () => unitMapMetric,
  unitTranslations: () => unitTranslations
});
module.exports = __toCommonJS(units_exports);
const unitMapMetric = {
  temperature: "\xB0C",
  humidity: "%",
  precipitation_probability: "%",
  precipitation: "mm",
  snowfall_height: "m",
  rain: "mm",
  precipitation_sum: "mm",
  et0_fao: "mm",
  wind_speed: "km/h",
  wind_gusts: "km/h",
  freezing_level_height: "m",
  pm: "\xB5g/m\xB3",
  dust: "\xB5g/m\xB3",
  carbon_monoxide: "\xB5g/m\xB3",
  nitrogen_dioxide: "\xB5g/m\xB3",
  ozone: "\xB5g/m\xB3",
  cloud: "%",
  wind_direction: "\xB0",
  dew_point: "\xB0C",
  pressure: "hPa",
  sunshine: "h",
  snowfall: "cm",
  showers: "mm",
  showers_sum: "mm",
  snow_depth: "m",
  alder_pollen: "grains/m\xB3",
  birch_pollen: "grains/m\xB3",
  grass_pollen: "grains/m\xB3",
  mugwort_pollen: "grains/m\xB3",
  ragweed_pollen: "grains/m\xB3",
  olive_pollen: "grains/m\xB3",
  global_tilted_irradiance: "W/m\xB2",
  cape: "J/kg",
  lightning_potential: "J/kg",
  visibility: "m",
  shortwave_radiation: "W/m\xB2",
  direct_radiation: "W/m\xB2",
  diffuse_radiation: "W/m\xB2"
};
const unitMapImperial = {
  temperature: "\xB0F",
  humidity: "%",
  precipitation_probability: "%",
  precipitation: "inch",
  snowfall_height: "ft",
  precipitation_sum: "inch",
  et0_fao: "inch",
  rain: "inch",
  wind_speed: "mph",
  wind_gusts: "mph",
  freezing_level_height: "ft",
  pm: "\xB5g/m\xB3",
  dust: "\xB5g/m\xB3",
  carbon_monoxide: "\xB5g/m\xB3",
  nitrogen_dioxide: "\xB5g/m\xB3",
  ozone: "\xB5g/m\xB3",
  cloud: "%",
  wind_direction: "\xB0",
  dew_point: "\xB0F",
  pressure: "inHg",
  sunshine: "h",
  snowfall: "inch",
  showers: "inch",
  showers_sum: "inch",
  snow_depth: "inch",
  global_tilted_irradiance: "W/m\xB2",
  cape: "J/kg",
  lightning_potential: "J/kg",
  visibility: "ft",
  shortwave_radiation: "W/m\xB2",
  direct_radiation: "W/m\xB2",
  diffuse_radiation: "W/m\xB2"
};
const unitTranslations = {
  de: {
    "grains/m\xB3": "K\xF6rner/m\xB3",
    "grains/m3": "K\xF6rner/m\xB3"
  },
  en: {
    "grains/m\xB3": "grains/m\xB3",
    "grains/m3": "grains/m3"
  },
  pl: {
    "grains/m\xB3": "ziaren/m\xB3",
    "grains/m3": "ziaren/m3"
  },
  uk: {
    "grains/m\xB3": "\u0437\u0435\u0440\u043D\u0430/m\xB3",
    "grains/m3": "\u0437\u0435\u0440\u043D\u0430/m3"
  },
  pt: {
    "grains/m\xB3": "gr\xE3os/m\xB3",
    "grains/m3": "gr\xE3os/m3"
  },
  zh: {
    "grains/m\xB3": "\u9897/\u7ACB\u65B9\u7C73",
    "grains/m3": "\u9897/\u7ACB\u65B9\u7C73"
  },
  cn: {
    "grains/m\xB3": "\u9897/\u7ACB\u65B9\u7C73",
    "grains/m3": "\u9897/\u7ACB\u65B9\u7C73"
  },
  ru: {
    "grains/m\xB3": "\u0437\u0435\u0440\u043D\u0430/m\xB3",
    "grains/m3": "\u0437\u0435\u0440\u043D\u0430/m3"
  },
  fr: {
    "grains/m\xB3": "grains/m\xB3",
    "grains/m3": "grains/m3"
  },
  it: {
    "grains/m\xB3": "grani/m\xB3",
    "grains/m3": "grani/m3"
  },
  nl: {
    "grains/m\xB3": "korrels/m\xB3",
    "grains/m3": "korrels/m3"
  },
  es: {
    "grains/m\xB3": "granos/m\xB3",
    "grains/m3": "granos/m3"
  }
};
const HPA_TO_INHG = 0.0295299830714;
const FEET_TO_INCHES = 12;
const IMPERIAL_PRESSURE_KEYS = ["pressure_msl", "pressure_msl_mean"];
function convertValue(value, factor, decimals) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return value;
  }
  return parseFloat((value * factor).toFixed(decimals));
}
function convertSeries(container, key, factor, decimals) {
  if (!container || typeof container !== "object") {
    return;
  }
  const series = container;
  const values = series[key];
  if (Array.isArray(values)) {
    series[key] = values.map((value) => convertValue(value, factor, decimals));
  } else if (key in series) {
    series[key] = convertValue(values, factor, decimals);
  }
}
function convertToImperialUnits(data) {
  if (!data || typeof data !== "object") {
    return;
  }
  const response = data;
  for (const section of ["current", "hourly", "daily", "minutely_15"]) {
    for (const key of IMPERIAL_PRESSURE_KEYS) {
      convertSeries(response[section], key, HPA_TO_INHG, 2);
    }
  }
  convertSeries(response.hourly, "snow_depth", FEET_TO_INCHES, 2);
}
function getSnowfallLineOffset(isImperial) {
  return isImperial ? 984.25 : 300;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  convertToImperialUnits,
  getSnowfallLineOffset,
  unitMapImperial,
  unitMapMetric,
  unitTranslations
});
//# sourceMappingURL=units.js.map
