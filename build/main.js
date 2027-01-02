"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var utils = __toESM(require("@iobroker/adapter-core"));
var import_words = require("./lib/words");
var import_i18n = require("./i18n");
var import_api_caller = require("./lib/api_caller");
var import_pv_service = require("./lib/pv-service");
var import_units = require("./lib/units");
var import_role_mapping = require("./lib/role_mapping");
var import_widget_html_creator = require("./lib/widget_html_creator");
var import_timezone = require("./lib/timezone");
var SunCalc = __toESM(require("suncalc"));
class OpenMeteoWeather extends utils.Adapter {
  updateInterval = void 0;
  pvService = void 0;
  systemLang = "de";
  systemTimeZone = "Europe/Berlin";
  // Cached values für Performance
  cachedTranslations = null;
  cachedUnitMap = null;
  cachedIsImperial = false;
  // Objekt-Caching für bereits erstellte States (verhindert redundante DB-Zugriffe)
  createdObjects = /* @__PURE__ */ new Set();
  // Update-Sperre um Überschneidungen zu verhindern
  isUpdating = false;
  // System-Koordinaten aus ioBroker-Systemkonfiguration
  systemLatitude = null;
  systemLongitude = null;
  // Konstanten für Icon-Mapping
  WIND_DIRECTION_FILES = [
    "n.png",
    "no.png",
    "o.png",
    "so.png",
    "s.png",
    "sw.png",
    "w.png",
    "nw.png"
  ];
  MOON_PHASE_ICONS = {
    new_moon: "nm.png",
    waxing_crescent: "zsm.png",
    first_quarter: "ev.png",
    waxing_gibbous: "zdm.png",
    full_moon: "vm.png",
    waning_gibbous: "adm.png",
    last_quarter: "lv.png",
    waning_crescent: "asm.png"
  };
  // Initialisiert die Basisklasse des Adapters
  constructor(options = {}) {
    super({ ...options, name: "open-meteo-weather" });
    this.on("ready", this.onReady.bind(this));
    this.on("unload", this.onUnload.bind(this));
  }
  // Holt die passende Übersetzung für Objektnamen aus den i18n Dateien
  getI18nObject(key) {
    const obj = {};
    for (const lang in import_i18n.translations) {
      obj[lang] = import_i18n.translations[lang][key] || import_i18n.translations.en[key] || key;
    }
    return obj;
  }
  getTranslation(key) {
    if (!import_i18n.translations) {
      return key;
    }
    return import_i18n.translations[this.systemLang]?.[key] || import_i18n.translations.en?.[key] || key;
  }
  // Wandelt Gradzahlen in Himmelsrichtungen als Text um
  getWindDirection(deg) {
    const directions = this.cachedTranslations.dirs || ["N", "NO", "O", "SO", "S", "SW", "W", "NW"];
    const index = Math.round(deg / 45) % 8;
    return directions[index];
  }
  // Liefert den Pfad zum passenden Icon für die Windrichtung
  getWindDirectionIcon(deg) {
    const index = Math.round(deg / 45) % 8;
    const useDirect2 = this.config.isWinddirection_icon;
    const subFolder = useDirect2 ? "direct_2/" : "";
    return `/adapter/${this.name}/icons/wind_direction_icons/${subFolder}${this.WIND_DIRECTION_FILES[index]}`;
  }
  // Ermittelt basierend auf der Mondphase das passende Icon
  getMoonPhaseIcon(phaseKey) {
    const fileName = this.MOON_PHASE_ICONS[phaseKey] || "nm.png";
    return `/adapter/${this.name}/icons/moon_phases/${fileName}`;
  }
  // Ermittelt basierend auf der Windgeschwindigkeit das passende Warn-Icon
  getWindGustIcon(gusts) {
    const factor = this.cachedIsImperial ? 1.60934 : 1;
    if (gusts < 39 / factor) {
      return `/adapter/${this.name}/icons/wind_icons/z.png`;
    }
    if (gusts < 50 / factor) {
      return `/adapter/${this.name}/icons/wind_icons/0.png`;
    }
    if (gusts < 62 / factor) {
      return `/adapter/${this.name}/icons/wind_icons/1.png`;
    }
    if (gusts < 75 / factor) {
      return `/adapter/${this.name}/icons/wind_icons/2.png`;
    }
    if (gusts < 89 / factor) {
      return `/adapter/${this.name}/icons/wind_icons/3.png`;
    }
    return `/adapter/${this.name}/icons/wind_icons/4.png`;
  }
  // Errechnet den Taupunkt unter Berücksichtigung der eingestellten Maßeinheit
  calculateDewPoint(temp, humidity) {
    const t = this.cachedIsImperial ? (temp - 32) * 5 / 9 : temp;
    const rh = humidity / 100;
    const a = 17.625;
    const b = 243.04;
    const alpha = Math.log(rh) + a * t / (b + t);
    let dewPoint = b * alpha / (a - alpha);
    if (this.cachedIsImperial) {
      dewPoint = dewPoint * 9 / 5 + 32;
    }
    return parseFloat(dewPoint.toFixed(1));
  }
  // Setzt die Grundeinstellungen beim Start und startet den Update-Zyklus
  async onReady() {
    this.log.debug("onReady: Adapter starting...");
    const locations = this.config.locations || [];
    let configChanged = false;
    for (const loc of locations) {
      if (loc.create_widget === void 0) {
        loc.create_widget = false;
        configChanged = true;
      }
      if (loc.daysCount === void 0) {
        loc.daysCount = 6;
        configChanged = true;
      }
      if (loc.hoursCount === void 0) {
        loc.hoursCount = 6;
        configChanged = true;
      }
      if (loc.fSizeTemp === void 0) {
        loc.fSizeTemp = 40;
        configChanged = true;
      }
      if (loc.fSizeAll === void 0) {
        loc.fSizeAll = 15;
        configChanged = true;
      }
      if (loc.fSizeDay === void 0) {
        loc.fSizeDay = 15;
        configChanged = true;
      }
      if (loc.fSizeHour === void 0) {
        loc.fSizeHour = 15;
        configChanged = true;
      }
    }
    if (configChanged) {
      this.log.info("Old configuration detected: Default values \u200B\u200Bfor widget settings have been added.");
      await this.extendForeignObjectAsync(`system.adapter.${this.namespace}`, { native: { locations } });
      return;
    }
    try {
      const sysConfig = await this.getForeignObjectAsync("system.config");
      if (sysConfig && sysConfig.common) {
        this.systemLang = sysConfig.common.language || "de";
        this.systemTimeZone = sysConfig.common.timezone || "Europe/Berlin";
        const sysLat = sysConfig.common.latitude;
        const sysLon = sysConfig.common.longitude;
        if (sysLat != null && sysLat !== "" && sysLon != null && sysLon !== "") {
          this.systemLatitude = parseFloat(sysLat);
          this.systemLongitude = parseFloat(sysLon);
        }
        this.log.debug(`onReady: System language: ${this.systemLang}, Timezone: ${this.systemTimeZone}`);
      }
      await this.extendForeignObjectAsync(this.namespace, {
        type: "meta",
        common: {
          name: {
            en: "Open-Meteo Weather Service",
            de: "Open-Meteo Wetterdienst",
            pl: "Us\u0142uga pogodowa Open-Meteo",
            ru: "\u0421\u0435\u0440\u0432\u0438\u0441 \u043F\u043E\u0433\u043E\u0434\u044B Open-Meteo",
            it: "Servizio meteo Open-Meteo",
            es: "Servicio meteorol\xF3gico Open-Meteo",
            "zh-cn": "Open-Meteo \u5929\u6C14\u670D\u52A1",
            fr: "Service m\xE9t\xE9o Open-Meteo",
            pt: "Servi\xE7o meteorol\xF3gico Open-Meteo",
            nl: "Open-Meteo Weerdienst",
            uk: "\u0421\u0435\u0440\u0432\u0456\u0441 \u043F\u043E\u0433\u043E\u0434\u0438 Open-Meteo"
          },
          type: "meta.user"
        }
      });
      const config2 = this.config;
      this.cachedIsImperial = config2.isImperial || false;
      this.cachedUnitMap = this.cachedIsImperial ? import_units.unitMapImperial : import_units.unitMapMetric;
      this.cachedTranslations = import_words.weatherTranslations[this.systemLang] || import_words.weatherTranslations.de;
      await this.cleanupDeletedLocations();
      await this.setObjectNotExistsAsync("info", {
        type: "channel",
        common: {
          name: {
            en: "Information",
            de: "Information",
            pl: "Informacja",
            ru: "\u0418\u043D\u0444\u043E\u0440\u043C\u0430\u0446\u0438\u044F",
            it: "Informazione",
            es: "Informaci\xF3n",
            "zh-cn": "\u4FE1\u606F",
            fr: "Information",
            pt: "Informa\xE7\xE3o",
            nl: "Informatie",
            uk: "\u0406\u043D\u0444\u043E\u0440\u043C\u0430\u0446\u0456\u044F"
          }
        },
        native: {}
      });
      await this.extendObject("info.lastUpdate_weather", {
        type: "state",
        common: {
          name: {
            en: "Last Update Weather Data",
            de: "Letztes Update Wetterdaten",
            pl: "Ostatnia aktualizacja danych pogodowych",
            ru: "\u041F\u043E\u0441\u043B\u0435\u0434\u043D\u0435\u0435 \u043E\u0431\u043D\u043E\u0432\u043B\u0435\u043D\u0438\u0435 \u0434\u0430\u043D\u043D\u044B\u0445 \u043E \u043F\u043E\u0433\u043E\u0434\u0435",
            it: "Ultimo aggiornamento dati meteo",
            es: "\xDAltima actualizaci\xF3n de datos meteorol\xF3gicos",
            "zh-cn": "\u6700\u540E\u66F4\u65B0\u5929\u6C14\u6570\u636E",
            fr: "Derni\xE8re mise \xE0 jour des donn\xE9es m\xE9t\xE9orologiques",
            pt: "\xDAltima atualiza\xE7\xE3o dos dados meteorol\xF3gicos",
            nl: "Laatste update van de weersgegevens",
            uk: "\u041E\u0441\u0442\u0430\u043D\u043D\u0454 \u043E\u043D\u043E\u0432\u043B\u0435\u043D\u043D\u044F \u0434\u0430\u043D\u0438\u0445 \u043F\u0440\u043E \u043F\u043E\u0433\u043E\u0434\u0443"
          },
          type: "number",
          role: "value.time",
          read: true,
          write: false
        },
        native: {}
      });
    } catch (err) {
      this.log.error(`Initialization failed: ${err.message}`);
    }
    await this.migrateRolesIfNeeded();
    await this.updateData();
    const config = this.config;
    const minutes = parseInt(config.updateInterval) || 30;
    const scheduleNext = () => {
      const now = /* @__PURE__ */ new Date();
      const nextMinute = Math.ceil(now.getMinutes() / minutes) * minutes;
      const nextRun = new Date(now);
      nextRun.setSeconds(0, 0);
      if (nextMinute >= 60) {
        nextRun.setHours(nextRun.getHours() + 1);
        nextRun.setMinutes(3);
      } else {
        nextRun.setMinutes(nextMinute + 3);
      }
      let delay = nextRun.getTime() - now.getTime();
      if (delay < 1e3) {
        delay = minutes * 60 * 1e3;
      }
      this.log.info(`Next Weather update at ${nextRun.toLocaleTimeString()} (in ${Math.round(delay / 1e3)}s)`);
      this.updateInterval = this.setTimeout(async () => {
        await this.updateData();
        scheduleNext();
      }, delay);
    };
    scheduleNext();
    this.log.debug(`onReady: Scheduled update every ${minutes} minutes (+3 min offset).`);
    if (this.config.enablePV) {
      this.log.info("PV Service is enabled, initializing...");
      try {
        this.pvService = new import_pv_service.PVService(this);
        await this.pvService.init();
      } catch (err) {
        this.log.error(`Failed to initialize PV Service: ${err}`);
      }
    } else {
      this.log.info("PV Service is disabled, checking for cleanup...");
      try {
        await this.delObjectAsync("pv-forecast", { recursive: true });
        await this.delObjectAsync("info.lastUpdate_PV_Forecast");
        this.log.debug("PV-Forecast data points cleaned up.");
      } catch {
      }
    }
  }
  async cleanupDeletedLocations() {
    this.log.debug("cleanupDeletedLocations: Starting cleanup check...");
    const config = this.config;
    const locations = config.locations || [];
    const validFolders = new Set(locations.map((loc) => loc.name.replace(/[^a-zA-Z0-9]/g, "_")));
    const forecastDays = parseInt(config.forecastDays) || 1;
    const forecastHoursEnabled = config.forecastHoursEnabled || false;
    const airQualityEnabled = config.airQualityEnabled || false;
    const hoursLimit = parseInt(config.forecastHours) || 24;
    const allObjects = await this.getAdapterObjectsAsync();
    let deletedCount = 0;
    for (const objId in allObjects) {
      const parts = objId.split(".");
      if (parts.length > 2) {
        const folderName = parts[2];
        if (objId.endsWith(".info.lastUpdate")) {
          this.log.debug(`Clean up outdated state from previous version: ${objId}`);
          await this.delObjectAsync(objId);
          deletedCount++;
          continue;
        }
        if (folderName === "pv-forecast" || folderName === "info") {
          continue;
        }
        if (!validFolders.has(folderName)) {
          this.log.debug(`Delete outdated location:: ${folderName}`);
          await this.delObjectAsync(objId, { recursive: true });
          deletedCount++;
          continue;
        }
        if (!airQualityEnabled && objId.includes(`${folderName}.air`)) {
          await this.delObjectAsync(objId, { recursive: true });
          deletedCount++;
          continue;
        }
        if (!forecastHoursEnabled && objId.includes(`${folderName}.weather.forecast.hourly`)) {
          await this.delObjectAsync(objId, { recursive: true });
          deletedCount++;
          continue;
        }
        if (objId.includes(`${folderName}.weather.forecast.15min`)) {
          if (!config.forecast15Enabled) {
            await this.delObjectAsync(objId, { recursive: true });
            deletedCount++;
            continue;
          }
          const f15Match = objId.match(/\.15min\.(\d+)/);
          if (f15Match) {
            const f15Num = parseInt(f15Match[1]);
            const f15Limit = parseInt(config.forecast15) || 4;
            if (f15Num >= f15Limit) {
              await this.delObjectAsync(objId, { recursive: true });
              deletedCount++;
              continue;
            }
          }
        }
        if (objId.includes(`${folderName}.weather.forecast.day`) && !objId.includes(".hourly.")) {
          const dayMatch = objId.match(/\.day(\d+)/);
          if (dayMatch) {
            const dayNum = parseInt(dayMatch[1]);
            if (dayNum >= forecastDays) {
              await this.delObjectAsync(objId, { recursive: true });
              deletedCount++;
              continue;
            }
          }
        }
        if (objId.includes(`${folderName}.air.forecast.day`)) {
          const aqDayMatch = objId.match(/\.day(\d+)/);
          if (aqDayMatch) {
            const aqDayNum = parseInt(aqDayMatch[1]);
            const aqLimit = airQualityEnabled ? parseInt(config.airQualityForecastDays) || 0 : 0;
            if (aqDayNum >= aqLimit) {
              this.log.debug(
                `Correct outdated air quality forecast day: ${folderName}.air.forecast.day${aqDayNum}`
              );
              await this.delObjectAsync(objId, { recursive: true });
              deletedCount++;
              continue;
            }
          }
        }
        if (forecastHoursEnabled && objId.includes(".hourly.next_hours.hour")) {
          const hourMatch = objId.match(/\.hour(\d+)/);
          if (hourMatch) {
            const hourNum = parseInt(hourMatch[1]);
            if (hourNum >= hoursLimit) {
              await this.delObjectAsync(objId, { recursive: true });
              deletedCount++;
              continue;
            }
          }
        }
      }
    }
    this.log.debug(`cleanupDeletedLocations: Finished. Objects deleted: ${deletedCount}`);
  }
  // Prüft beim Start, ob sich die Rollen-Zuordnung geändert hat, und aktualisiert ggf. alle bestehenden Objekte
  async migrateRolesIfNeeded() {
    const versionStateId = "info.roleMappingVersion";
    const currentVersion = import_role_mapping.ROLE_MAPPING_VERSION;
    await this.extendObject(versionStateId, {
      type: "state",
      common: {
        name: "Role Mapping Version",
        type: "number",
        role: "value",
        read: true,
        write: false
      },
      native: {}
    });
    const versionState = await this.getStateAsync(versionStateId);
    const savedVersion = versionState ? versionState.val : 0;
    if (savedVersion >= currentVersion) {
      this.log.debug(`migrateRolesIfNeeded: Roles are up to date (v${currentVersion}), skipping.`);
      return;
    }
    this.log.info(
      `migrateRolesIfNeeded: Role mapping updated (v${savedVersion} \u2192 v${currentVersion}). Updating existing objects...`
    );
    const allObjects = await this.getAdapterObjectsAsync();
    let updatedCount = 0;
    for (const objId in allObjects) {
      const obj = allObjects[objId];
      if (obj.type !== "state") {
        continue;
      }
      const parts = objId.split(".");
      const key = parts[parts.length - 1];
      if (!import_role_mapping.MANAGED_ROLE_KEYS.has(key)) {
        continue;
      }
      let context = "current";
      if (objId.includes(".forecast.day")) {
        context = "daily";
      } else if (objId.includes(".forecast.hourly") || objId.includes(".forecast.15min")) {
        context = "hourly";
      }
      let index = void 0;
      const dayMatch = objId.match(/\.day(\d+)\.[^.]+$/);
      const hourMatch = objId.match(/\.hour(\d+)\.[^.]+$/);
      const slotMatch = objId.match(/\.15min\.(\d+)\.[^.]+$/);
      if (dayMatch) {
        index = parseInt(dayMatch[1]);
      } else if (hourMatch) {
        index = parseInt(hourMatch[1]);
      } else if (slotMatch) {
        index = parseInt(slotMatch[1]);
      }
      const newRole = (0, import_role_mapping.getRole)(context, key, index);
      const currentRole = obj.common?.role;
      if (currentRole !== newRole) {
        this.log.debug(`migrateRolesIfNeeded: Updating role for ${objId}: "${currentRole}" \u2192 "${newRole}"`);
        await this.extendObject(objId, { common: { role: newRole } });
        updatedCount++;
      }
    }
    await this.setState(versionStateId, { val: currentVersion, ack: true });
    this.log.info(
      `migrateRolesIfNeeded: Done. ${updatedCount} object(s) updated to role mapping v${currentVersion}.`
    );
  }
  // Steuert den Abruf der Wetterdaten und verteilt sie an die Verarbeitungsfunktionen
  async updateData() {
    if (this.isUpdating) {
      this.log.warn("Update skipped: Previous update is still running.");
      return;
    }
    this.isUpdating = true;
    this.log.debug("updateData: Starting data fetch for all locations...");
    try {
      const config = this.config;
      const locations = config.locations;
      if (!locations || !Array.isArray(locations) || locations.length === 0) {
        if (!this.config.enablePV) {
          this.log.warn(
            "No locations configured. Please add at least one weather location or enable PV-Forecast."
          );
        } else {
          this.log.debug("Skipping weather update because no locations are defined (PV-Forecast is active).");
          await this.delObjectAsync("info.lastUpdate_weather");
        }
        return;
      }
      let processedLocations = 0;
      for (const loc of locations) {
        const folderName = loc.name.replace(/[^a-zA-Z0-9]/g, "_");
        await this.setObjectNotExistsAsync(folderName, {
          type: "device",
          common: {
            name: {
              en: "location",
              de: "Standort",
              ru: "\u0440\u0430\u0441\u043F\u043E\u043B\u043E\u0436\u0435\u043D\u0438\u0435",
              pt: "localiza\xE7\xE3o",
              nl: "locatie",
              fr: "emplacement",
              it: "posizione",
              es: "ubicaci\xF3n",
              pl: "lokalizacja",
              uk: "\u043C\u0456\u0441\u0446\u0435\u0437\u043D\u0430\u0445\u043E\u0434\u0436\u0435\u043D\u043D\u044F",
              "zh-cn": "\u5730\u70B9"
            },
            desc: {
              en: "Your configured location",
              de: "Ihr konfigurierter Standort",
              ru: "\u0412\u0430\u0448\u0435 \u0443\u043A\u0430\u0437\u0430\u043D\u043D\u043E\u0435 \u043C\u0435\u0441\u0442\u043E\u043F\u043E\u043B\u043E\u0436\u0435\u043D\u0438\u0435",
              pt: "Sua localiza\xE7\xE3o configurada",
              nl: "Uw geconfigureerde locatie",
              fr: "Votre emplacement configur\xE9",
              it: "La tua posizione configurata",
              es: "Su ubicaci\xF3n configurada",
              pl: "Twoja skonfigurowana lokalizacja",
              uk: "\u0412\u0430\u0448\u0435 \u043D\u0430\u043B\u0430\u0448\u0442\u043E\u0432\u0430\u043D\u0435 \u043C\u0456\u0441\u0446\u0435\u0437\u043D\u0430\u0445\u043E\u0434\u0436\u0435\u043D\u043D\u044F",
              "zh-cn": "\u60A8\u914D\u7F6E\u7684\u4F4D\u7F6E"
            }
          },
          native: {}
        });
        let channels = [
          {
            id: "weather",
            name: {
              en: "Weather",
              de: "Wetter",
              pl: "Pogoda",
              ru: "\u041F\u043E\u0433\u043E\u0434\u0430",
              it: "Meteo",
              es: "Clima",
              "zh-cn": "\u5929\u6C14",
              fr: "M\xE9t\xE9o",
              pt: "Clima",
              nl: "Weer",
              uk: "\u041F\u043E\u0433\u043E\u0434\u0430"
            }
          },
          {
            id: "weather.current",
            name: {
              en: "Current weather",
              de: "Aktuelles Wetter",
              pl: "Aktualna pogoda",
              ru: "\u0422\u0435\u043A\u0443\u0449\u0430\u044F \u043F\u043E\u0433\u043E\u0434\u0430",
              it: "Meteo attuale",
              es: "Clima actual",
              "zh-cn": "\u5F53\u524D\u5929\u6C14",
              fr: "M\xE9t\xE9o actuelle",
              pt: "Clima atual",
              nl: "Huidige weer",
              uk: "\u041F\u043E\u0442\u043E\u0447\u043D\u0430 \u043F\u043E\u0433\u043E\u0434\u0430"
            }
          },
          {
            id: "weather.forecast",
            name: {
              en: "Weather forecast",
              de: "Wettervorhersage",
              pl: "Prognoza pogody",
              ru: "\u041F\u0440\u043E\u0433\u043D\u043E\u0437 pogody",
              it: "Previsioni meteo",
              es: "Pron\xF3stico del tiempo",
              "zh-cn": "\u5929\u6C14\u9884\u62A5",
              fr: "Pr\xE9visions m\xE9t\xE9o",
              pt: "Previs\xE3o do tempo",
              nl: "Weersverwachting",
              uk: "\u041F\u0440\u043E\u0433\u043D\u043E\u0437 \u043F\u043E\u0433\u043E\u0434\u0438"
            }
          },
          {
            id: "air",
            name: {
              en: "Air quality",
              de: "Luftqualit\xE4t",
              pl: "Jako\u015B\u0107 powietrza",
              ru: "\u041A\u0430\u0447\u0435\u0441\u0442\u0432\u043E \u0432\u043E\u0437\u0434\u0443\u0445\u0430",
              it: "Qualit\xE0 dell'aria",
              es: "Calidad del aire",
              "zh-cn": "\u7A7A\u6C14\u8D28\u91CF",
              fr: "Qualit\xE9 de l'air",
              pt: "Qualidade do ar",
              nl: "Luchtkwaliteit",
              uk: "\u042F\u043A\u0456\u0441\u0442\u044C \u043F\u043E\u0432\u0456\u0442\u0440\u044F"
            }
          },
          {
            id: "air.current",
            name: {
              en: "Current air quality",
              de: "Aktuelle Luftqualit\xE4t",
              pl: "Aktualna jako\u015B\u0107 powietrza",
              ru: "\u0422\u0435\u043A\u0443\u0449\u0435\u0435 \u043A\u0430\u0447\u0435\u0441\u0442\u0432\u043E \u0432\u043E\u0437\u0434\u0443\u0445\u0430",
              it: "Qualit\xE0 dell'aria attuale",
              es: "Calidad del aire actual",
              "zh-cn": "\u5F53\u524D\u7A7A\u6C14\u8D28\u91CF",
              fr: "Qualit\xE9 de l'air actuelle",
              pt: "Qualidade do ar atual",
              nl: "Huidige luchtkwaliteit",
              uk: "\u041F\u043E\u0442\u043E\u0447\u043D\u0430 \u044F\u043A\u0456\u0441\u0442\u044C \u043F\u043E\u0432\u0456\u0442\u0440\u044F"
            }
          },
          {
            id: "air.forecast",
            name: {
              en: "Air quality forecast",
              de: "Luftqualit\xE4ts-Vorhersage",
              pl: "Prognoza jako\u015Bci powietrza",
              ru: "\u041F\u0440\u043E\u0433\u043D\u043E\u0437 \u043A\u0430\u0447\u0435\u0441\u0442\u0432\u0430 \u0432\u043E\u0437\u0434\u0443\u0445\u0430",
              it: "Previsioni qualit\xE0 dell'aria",
              es: "Pron\xF3stico de calidad del aire",
              "zh-cn": "\u7A7A\u6C14\u8D28\u91CF\u9810\u5831",
              fr: "Pr\xE9visions qualit\xE9 de l'air",
              pt: "Previs\xE3o de qualidade do ar",
              nl: "Luchtkwaliteit verwachting",
              uk: "\u041F\u0440\u043E\u0433\u043D\u043E\u0437 \u044F\u043A\u043E\u0441\u0442\u0456 \u043F\u043E\u0432\u0456\u0442\u0440\u044F"
            }
          }
        ];
        if (!config.airQualityEnabled) {
          this.log.debug(`Skipping air quality channels for ${loc.name} because it is disabled in config`);
          channels = channels.filter((chan) => !chan.id.startsWith("air"));
        }
        for (const chan of channels) {
          await this.setObjectNotExistsAsync(`${folderName}.${chan.id}`, {
            type: "channel",
            common: { name: chan.name },
            native: {}
          });
        }
        let latitude = loc.latitude;
        let longitude = loc.longitude;
        const latMissing = loc.latitude == null || loc.latitude === "" || isNaN(Number(loc.latitude));
        const lonMissing = loc.longitude == null || loc.longitude === "" || isNaN(Number(loc.longitude));
        if (latMissing || lonMissing) {
          this.log.debug("longitude and/or latitude not set, try loading system configuration");
          if (this.systemLatitude != null && this.systemLongitude != null) {
            latitude = this.systemLatitude;
            longitude = this.systemLongitude;
            this.log.info(
              `Update: Using system coordinates for location "${loc.name}": ${latitude}/${longitude}`
            );
          } else {
            this.log.error(
              "Please set the longitude and latitude manual in the adapter or in your system configuration!"
            );
            continue;
          }
        }
        this.log.debug(`updateData: Fetching data for ${loc.name} (${latitude}/${longitude})`);
        const data = await (0, import_api_caller.fetchAllWeatherData)(
          {
            latitude,
            longitude,
            forecastDays: config.forecastDays || 7,
            forecastHours: config.forecastHours || 1,
            forecastHoursEnabled: config.forecastHoursEnabled || false,
            forecast15Enabled: config.forecast15Enabled || false,
            forecast15: config.forecast15 || 4,
            airQualityEnabled: config.airQualityEnabled || false,
            airQualityForecastDays: parseInt(config.airQualityForecastDays) || 0,
            timezone: loc.timezone || this.systemTimeZone,
            isImperial: config.isImperial || false
          },
          this.log
        );
        if (this.cachedIsImperial && data.weather) {
          (0, import_units.convertToImperialUnits)(data.weather);
        }
        if (data.weather) {
          this.log.debug(`updateData: Processing weather for ${folderName}`);
          await this.processWeatherData(data.weather, folderName, latitude, longitude);
        }
        if (data.hourly) {
          this.log.debug(`updateData: Processing hourly forecast for ${folderName}`);
          await this.processForecastHoursData(data.hourly, folderName);
        }
        if (config.forecast15Enabled && data.weather && data.weather.minutely_15) {
          this.log.debug(`updateData: Processing 15-minute forecast for ${folderName}`);
          await this.processForecast15Data(data.weather.minutely_15, folderName);
        }
        if (data.air) {
          this.log.debug(`updateData: Processing air quality for ${folderName}`);
          await this.processAirQualityData(data.air, folderName);
        }
        await this.updateWidgetHtml(loc, folderName);
        if (data.weather || data.air) {
          processedLocations++;
        }
      }
      this.log.debug("updateData: All Weather locations processed successfully.");
      if (processedLocations > 0) {
        await this.setState("info.lastUpdate_weather", { val: (/* @__PURE__ */ new Date()).getTime(), ack: true });
      } else {
        this.log.warn("No weather location could be updated; leaving info.lastUpdate_weather unchanged.");
      }
    } catch (error) {
      this.log.error(`Retrieval failed: ${error.message}`);
    } finally {
      this.isUpdating = false;
    }
  }
  // Verarbeitet aktuelle Wetterdaten sowie die tägliche Vorhersage inkl. lokaler Monddaten
  async processWeatherData(data, locationPath, lat, lon) {
    const t = this.cachedTranslations;
    if (data.current) {
      const isDay = data.current.is_day;
      const root = `${locationPath}.weather.current`;
      if (typeof data.current.temperature_2m === "number" && typeof data.current.relative_humidity_2m === "number") {
        const dp = this.calculateDewPoint(data.current.temperature_2m, data.current.relative_humidity_2m);
        const dpRole = (0, import_role_mapping.getRole)("current", "dew_point_2m");
        await this.extendOrCreateState(`${root}.dew_point_2m`, dp, dpRole, "dew_point_2m");
      }
      for (const key in data.current) {
        let val = data.current[key];
        if (key === "time" && typeof val === "string") {
          val = new Date(val).toLocaleString(this.systemLang, {
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            hour12: this.systemLang === "en"
          });
        }
        const role = (0, import_role_mapping.getRole)("current", key);
        await this.extendOrCreateState(`${root}.${key}`, val, role, key);
        if (key === "weather_code") {
          await this.createCustomState(`${root}.weather_text`, t.codes[val] || "?", "string", "text", "");
          const useNightBright = this.config.isNight_icon;
          const useAnimated = this.config.select_icon === 0;
          const iconPath = useAnimated ? `/adapter/${this.name}/icons/animated/${isDay === 1 ? "day" : "night"}/${val}.svg` : isDay === 1 ? `/adapter/${this.name}/icons/weather_icons/${val}.png` : useNightBright ? `/adapter/${this.name}/icons/night_bright/${val}nh.png` : `/adapter/${this.name}/icons/night_dark/${val}n.png`;
          await this.createCustomState(`${root}.icon_url`, iconPath, "string", "weather.icon", "");
        }
        if (key === "wind_direction_10m" && typeof val === "number") {
          await this.createCustomState(
            `${root}.wind_direction_text`,
            this.getWindDirection(val),
            "string",
            "text",
            ""
          );
          await this.createCustomState(
            `${root}.wind_direction_icon`,
            this.getWindDirectionIcon(val),
            "string",
            "weather.icon.wind",
            ""
          );
        }
        if (key === "wind_gusts_10m" && typeof val === "number") {
          await this.createCustomState(
            `${root}.wind_gust_icon`,
            this.getWindGustIcon(val),
            "string",
            "weather.icon.wind",
            ""
          );
        }
      }
    }
    if (data.daily) {
      for (let i = 0; i < (data.daily.time?.length || 0); i++) {
        const dayPath = `${locationPath}.weather.forecast.day${i}`;
        const dayId = `day${i}`;
        const dayName = {
          en: `Day ${i}`,
          de: `Tag ${i}`,
          pl: `Dzie\u0144 ${i}`,
          ru: `\u0414\u0435\u043D\u044C ${i}`,
          it: `Giorno ${i}`,
          es: `D\xEDa ${i}`,
          "zh-cn": `\u7B2C ${i} \u5929`,
          fr: `Jour ${i}`,
          pt: `Dia ${i}`,
          nl: `Dag ${i}`,
          uk: `\u0414\u0435\u043D\u044C ${i}`
        };
        await this.setObjectNotExistsAsync(`${locationPath}.weather.forecast.${dayId}`, {
          type: "channel",
          common: { name: dayName },
          native: {}
        });
        const forecastDate = new Date(data.daily.time[i]);
        const calendarDate = (0, import_timezone.parseCalendarDate)(data.daily.time[i]);
        const moonTimes = SunCalc.getMoonTimes(forecastDate, lat, lon);
        const moonIllumination = SunCalc.getMoonIllumination(forecastDate);
        const mRise = moonTimes.rise ? moonTimes.rise.toLocaleTimeString(this.systemLang, {
          hour: "2-digit",
          minute: "2-digit",
          hour12: this.systemLang === "en"
        }) : "--:--";
        const mSet = moonTimes.set ? moonTimes.set.toLocaleTimeString(this.systemLang, {
          hour: "2-digit",
          minute: "2-digit",
          hour12: this.systemLang === "en"
        }) : "--:--";
        await this.createCustomState(`${dayPath}.moonrise`, mRise, "string", "value", "");
        await this.createCustomState(`${dayPath}.moonset`, mSet, "string", "value", "");
        const phaseValue = moonIllumination.phase;
        let phaseKey = "";
        if (phaseValue < 0.02 || phaseValue > 0.98) {
          phaseKey = "new_moon";
        } else if (phaseValue >= 0.02 && phaseValue < 0.23) {
          phaseKey = "waxing_crescent";
        } else if (phaseValue >= 0.23 && phaseValue < 0.27) {
          phaseKey = "first_quarter";
        } else if (phaseValue >= 0.27 && phaseValue < 0.48) {
          phaseKey = "waxing_gibbous";
        } else if (phaseValue >= 0.48 && phaseValue < 0.52) {
          phaseKey = "full_moon";
        } else if (phaseValue >= 0.52 && phaseValue < 0.73) {
          phaseKey = "waning_gibbous";
        } else if (phaseValue >= 0.73 && phaseValue < 0.77) {
          phaseKey = "last_quarter";
        } else {
          phaseKey = "waning_crescent";
        }
        const phaseText = t.moon_phases ? t.moon_phases[phaseKey] : phaseKey;
        await this.createCustomState(`${dayPath}.moon_phase_text`, phaseText, "string", "text", "");
        await this.createCustomState(
          `${dayPath}.moon_phase_val`,
          parseFloat(phaseValue.toFixed(2)),
          "number",
          "value",
          ""
        );
        await this.createCustomState(
          `${dayPath}.moon_phase_icon`,
          this.getMoonPhaseIcon(phaseKey),
          "string",
          "url",
          ""
        );
        const sunTimes = SunCalc.getTimes(forecastDate, lat, lon);
        const solarNoon = sunTimes.solarNoon ? sunTimes.solarNoon.toLocaleTimeString(this.systemLang, {
          hour: "2-digit",
          minute: "2-digit",
          hour12: this.systemLang === "en"
        }) : "--:--";
        await this.createCustomState(`${dayPath}.solar_noon`, solarNoon, "string", "value", "");
        const nameDay = calendarDate.toLocaleDateString(this.systemLang, {
          weekday: "long",
          timeZone: "UTC"
        });
        await this.createCustomState(`${dayPath}.name_day`, nameDay, "string", "text", "");
        for (const key in data.daily) {
          let val = data.daily[key][i];
          if (key === "time" && typeof val === "string") {
            val = calendarDate.toLocaleDateString(this.systemLang, {
              day: "2-digit",
              month: "2-digit",
              year: "numeric",
              timeZone: "UTC"
            });
          }
          if (key === "sunshine_duration" && typeof val === "number") {
            val = parseFloat((val / 3600).toFixed(2));
          }
          if ((key === "sunrise" || key === "sunset") && typeof val === "string") {
            val = new Date(val).toLocaleTimeString(this.systemLang, {
              hour: "2-digit",
              minute: "2-digit",
              hour12: this.systemLang === "en"
            });
          }
          const role = (0, import_role_mapping.getRole)("daily", key, i);
          await this.extendOrCreateState(`${dayPath}.${key}`, val, role, key);
          if (key === "wind_direction_10m_dominant" && typeof val === "number") {
            await this.createCustomState(
              `${dayPath}.wind_direction_text`,
              this.getWindDirection(val),
              "string",
              "text",
              ""
            );
            await this.createCustomState(
              `${dayPath}.wind_direction_icon`,
              this.getWindDirectionIcon(val),
              "string",
              "url",
              ""
            );
          }
          if (key === "wind_gusts_10m_max" && typeof val === "number") {
            await this.createCustomState(
              `${dayPath}.wind_gust_icon`,
              this.getWindGustIcon(val),
              "string",
              "url",
              ""
            );
          }
          if (key === "weather_code") {
            await this.createCustomState(
              `${dayPath}.weather_text`,
              t.codes[val] || "?",
              "string",
              "text",
              ""
            );
            await this.createCustomState(
              `${dayPath}.icon_url`,
              this.config.select_icon === 0 ? `/adapter/${this.name}/icons/animated/day/${val}.svg` : `/adapter/${this.name}/icons/weather_icons/${val}.png`,
              "string",
              `weather.icon.forecast.${i}`,
              ""
            );
          }
        }
      }
    }
  }
  // Verarbeitet die 15-Minuten-Vorhersagedaten
  async processForecast15Data(data, locationPath) {
    const t = this.cachedTranslations;
    const config = this.config;
    const f15Limit = parseInt(config.forecast15) || 4;
    if (!data || !data.time || !Array.isArray(data.time)) {
      this.log.warn(`processForecast15Data: No valid minutely_15 data for ${locationPath}`);
      return;
    }
    await this.setObjectNotExistsAsync(`${locationPath}.weather.forecast.15min`, {
      type: "channel",
      common: {
        name: {
          en: "15-Minutes-Forecast",
          de: "15-Minuten-Vorhersage",
          pl: "Prognoza 15-minutowa",
          ru: "15-\u043C\u0438\u043D\u0443\u0442\u043D\u044B\u0439 \u043F\u0440\u043E\u0433\u043D\u043E\u0437",
          it: "Previsioni 15 minuti",
          es: "Pron\xF3stico de 15 minutos",
          "zh-cn": "15\u5206\u949F\u9884\u62A5",
          fr: "Pr\xE9visions 15 minutes",
          pt: "Previs\xE3o de 15 minutos",
          nl: "15-minuten verwachting",
          uk: "15-\u0445\u0432\u0438\u043B\u0438\u043D\u043D\u0438\u0439 \u043F\u0440\u043E\u0433\u043D\u043E\u0437"
        }
      },
      native: {}
    });
    for (let i = 0; i < data.time.length; i++) {
      if (i >= f15Limit) {
        break;
      }
      const slotPath = `${locationPath}.weather.forecast.15min.${i}`;
      await this.setObjectNotExistsAsync(slotPath, {
        type: "channel",
        common: {
          name: {
            en: `Dataset ${i + 1}`,
            de: `Datensatz ${i + 1}`,
            pl: `Zestaw danych ${i + 1}`,
            ru: `\u041D\u0430\u0431\u043E\u0440 \u0434\u0430\u043D\u043D\u044B\u0445 ${i + 1}`,
            it: `Set di dati ${i + 1}`,
            es: `Conjunto de datos ${i + 1}`,
            "zh-cn": `\u6570\u636E\u96C6 ${i + 1}`,
            fr: `Jeu de donn\xE9es ${i + 1}`,
            pt: `Conjunto de dados ${i + 1}`,
            nl: `Dataset ${i + 1}`,
            uk: `\u041D\u0430\u0431\u0456\u0440 \u0434\u0430\u043D\u0438\u0445 ${i + 1}`
          }
        },
        native: {}
      });
      const rawTime = data.time[i];
      if (typeof rawTime === "string") {
        const dateObj = new Date(rawTime);
        const dateTs = dateObj.getTime();
        const timeStr = dateObj.toLocaleTimeString(this.systemLang, {
          hour: "2-digit",
          minute: "2-digit",
          hour12: this.systemLang === "en"
        });
        const dateStr = dateObj.toLocaleDateString(this.systemLang, {
          day: "2-digit",
          month: "2-digit",
          year: "numeric"
        });
        await this.extendOrCreateState(`${slotPath}.date`, dateTs, "value.time", "date");
        await this.extendOrCreateState(`${slotPath}.time`, timeStr, "value", "time");
        await this.extendOrCreateState(`${slotPath}.date_text`, dateStr, "value", "date");
      }
      for (const key in data) {
        if (key === "time") {
          continue;
        }
        let val = data[key][i];
        if (key === "sunshine_duration" && typeof val === "number") {
          val = parseFloat((val / 3600).toFixed(2));
        }
        const role = (0, import_role_mapping.getRole)("hourly", key, i);
        await this.extendOrCreateState(`${slotPath}.${key}`, val, role, key);
        if (key === "weather_code" && val !== void 0) {
          await this.createCustomState(`${slotPath}.weather_text`, t.codes[val] || "?", "string", "text", "");
          const useAnimated = this.config.select_icon === 0;
          const useNightBright = this.config.isNight_icon;
          const isDaySlot = data.is_day ? data.is_day[i] : 1;
          const iconPath = useAnimated ? `/adapter/${this.name}/icons/animated/${isDaySlot === 1 ? "day" : "night"}/${val}.svg` : isDaySlot === 1 ? `/adapter/${this.name}/icons/weather_icons/${val}.png` : useNightBright ? `/adapter/${this.name}/icons/night_bright/${val}nh.png` : `/adapter/${this.name}/icons/night_dark/${val}n.png`;
          await this.createCustomState(
            `${slotPath}.icon_url`,
            iconPath,
            "string",
            `weather.icon.forecast.${i}`,
            ""
          );
        }
        if (key === "wind_direction_10m" && typeof val === "number") {
          await this.createCustomState(
            `${slotPath}.wind_direction_text`,
            this.getWindDirection(val),
            "string",
            "text",
            ""
          );
          await this.createCustomState(
            `${slotPath}.wind_direction_icon`,
            this.getWindDirectionIcon(val),
            "string",
            "weather.icon.wind",
            ""
          );
        }
        if (key === "wind_gusts_10m" && typeof val === "number") {
          await this.createCustomState(
            `${slotPath}.wind_gust_icon`,
            this.getWindGustIcon(val),
            "string",
            "weather.icon.wind",
            ""
          );
        }
      }
    }
  }
  // Verarbeitet die stündlichen Vorhersagedaten
  async processForecastHoursData(data, locationPath) {
    const t = this.cachedTranslations;
    const config = this.config;
    const hoursPer_h_Limit = parseInt(config.forecastHours) || 24;
    if (data.hourly && data.hourly.time) {
      const isDay = data.hourly.is_day;
      await this.setObjectNotExistsAsync(`${locationPath}.weather.forecast.hourly`, {
        type: "channel",
        common: {
          name: {
            en: "Hourly forecast",
            de: "St\xFCndliche Vorhersage",
            pl: "Prognoza godzinowa",
            ru: "\u041F\u043E\u0447\u0430\u0441\u043E\u0432\u043E\u0439 \u043F\u0440\u043E\u0433\u043D\u043E\u0437",
            it: "Previsioni orarie",
            es: "Pron\xF3stico por hora",
            "zh-cn": "\u6BCF\u5C0F\u65F6\u9884\u62A5",
            fr: "Pr\xE9visions horaires",
            pt: "Previs\xE3o hor\xE1ria",
            nl: "Uurlijkse verwachting",
            uk: "\u041F\u043E\u0433\u043E\u0434\u0438\u043D\u043D\u0438\u0439 \u043F\u0440\u043E\u0433\u043D\u043E\u0437"
          }
        },
        native: {}
      });
      await this.setObjectNotExistsAsync(`${locationPath}.weather.forecast.hourly.next_hours`, {
        type: "channel",
        common: {
          name: {
            en: "Next hours",
            de: "Kommende Stunden",
            pl: "Najbli\u017Csze godziny",
            ru: "\u0411\u043B\u0438\u0436\u0430\u0439\u0448\u0438\u0435 \u0447\u0430\u0441\u044B",
            it: "Prossime ore",
            es: "Pr\xF3ximas horas",
            "zh-cn": "\u63A5\u4E0B\u6765\u7684\u51E0\u5C0F\u65F6",
            fr: "Heures suivantes",
            pt: "Pr\xF3ximas horas",
            nl: "Komende uren",
            uk: "\u041D\u0430\u0439\u0431\u043B\u0438\u0436\u0447\u0456 \u0433\u043E\u0434\u0438\u043D\u0438"
          }
        },
        native: {}
      });
      for (let i = 0; i < data.hourly.time.length; i++) {
        if (i < hoursPer_h_Limit) {
          const hourPath = `${locationPath}.weather.forecast.hourly.next_hours.hour${i}`;
          await this.setObjectNotExistsAsync(hourPath, {
            type: "channel",
            common: {
              name: {
                en: `Hour ${i}`,
                de: `Stunde ${i}`,
                pl: `Godzina ${i}`,
                ru: `\u0427\u0430\u0441 ${i}`,
                it: `Ora ${i}`,
                es: `Hora ${i}`,
                "zh-cn": `\u5C0F\u65F6 ${i}`,
                fr: `Heure ${i}`,
                pt: `Hora ${i}`,
                nl: `Uur ${i}`,
                uk: `\u0413\u043E\u0434\u0438\u043D\u0430 ${i}`
              }
            },
            native: {}
          });
          for (const key in data.hourly) {
            let val = data.hourly[key][i];
            if (key === "time" && typeof val === "string") {
              const dateObj = new Date(val);
              await this.extendOrCreateState(`${hourPath}.date`, dateObj.getTime(), "value.time");
              val = dateObj.toLocaleTimeString(this.systemLang, {
                hour: "2-digit",
                minute: "2-digit",
                hour12: this.systemLang === "en"
              });
            }
            if (key === "sunshine_duration" && typeof val === "number") {
              val = parseFloat((val / 3600).toFixed(2));
            }
            const role = (0, import_role_mapping.getRole)("hourly", key, i);
            await this.extendOrCreateState(`${hourPath}.${key}`, val, role, key);
            if (key === "snowfall_height" && typeof val === "number") {
              const currentPrecip = data.hourly.precipitation ? data.hourly.precipitation[i] : 0;
              let finalValue = 0;
              if (currentPrecip > 0 && val >= 0) {
                finalValue = val;
              } else {
                const freezingLevel = data.hourly.freezing_level_height ? data.hourly.freezing_level_height[i] : 0;
                finalValue = Math.max(0, freezingLevel - (0, import_units.getSnowfallLineOffset)(this.cachedIsImperial));
              }
              await this.createCustomState(
                `${hourPath}.snowfall_height`,
                finalValue,
                "number",
                role,
                this.cachedUnitMap?.snowfall_height ?? ""
              );
            }
            if (key === "weather_code") {
              await this.createCustomState(
                `${hourPath}.weather_text`,
                t.codes[val] || "?",
                "string",
                "text",
                ""
              );
              const currentIsDayh = isDay ? isDay[i] : 1;
              const useNightBright = this.config.isNight_icon;
              const useAnimated = this.config.select_icon === 0;
              const iconPathHourly = useAnimated ? `/adapter/${this.name}/icons/animated/${currentIsDayh === 1 ? "day" : "night"}/${val}.svg` : currentIsDayh === 1 ? `/adapter/${this.name}/icons/weather_icons/${val}.png` : useNightBright ? `/adapter/${this.name}/icons/night_bright/${val}nh.png` : `/adapter/${this.name}/icons/night_dark/${val}n.png`;
              const iconRole = `weather.icon.forecast.${i}`;
              await this.createCustomState(
                `${hourPath}.icon_url`,
                iconPathHourly,
                "string",
                iconRole,
                ""
              );
            }
            if (key === "wind_direction_10m" && typeof val === "number") {
              await this.createCustomState(
                `${hourPath}.wind_direction_text`,
                this.getWindDirection(val),
                "string",
                "text",
                ""
              );
              await this.createCustomState(
                `${hourPath}.wind_direction_icon`,
                this.getWindDirectionIcon(val),
                "string",
                "url",
                ""
              );
            }
            if (key === "wind_gusts_10m" && typeof val === "number") {
              await this.createCustomState(
                `${hourPath}.wind_gust_icon`,
                this.getWindGustIcon(val),
                "string",
                "url",
                ""
              );
            }
          }
        }
      }
    }
  }
  // Verarbeitet Daten zur Luftqualität und Pollenbelastung
  async processAirQualityData(data, locationPath) {
    const t = this.cachedTranslations;
    const config = this.config;
    const aqForecastDays = parseInt(config.airQualityForecastDays) || 0;
    if (data.current) {
      const root = `${locationPath}.air.current`;
      for (const key in data.current) {
        let val = data.current[key];
        if (key === "time" && typeof val === "string") {
          val = new Date(val).toLocaleString(this.systemLang, {
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            hour12: this.systemLang === "en"
          });
        }
        const role = (0, import_role_mapping.getRole)("current", key);
        await this.extendOrCreateState(`${root}.${key}`, val, role, key);
        if (key.includes("pollen")) {
          const pollenText = this.mapPollenToText(val, t, key);
          await this.createCustomState(`${root}.${key}_text`, pollenText, "string", "text", "");
        }
      }
    }
    if (data.hourly && data.hourly.time && aqForecastDays > 0) {
      for (let day = 0; day < aqForecastDays; day++) {
        const dayPath = `${locationPath}.air.forecast.day${day}`;
        const dayName = {
          en: `Day ${day}`,
          de: `Tag ${day}`,
          pl: `Dzie\u0144 ${day}`,
          ru: `\u0414\u0435\u043D\u044C ${day}`,
          it: `Giorno ${day}`,
          es: `D\xEDa ${day}`,
          "zh-cn": `\u7B2C ${day} \u5929`,
          fr: `Jour ${day}`,
          pt: `Dia ${day}`,
          nl: `Dag ${day}`,
          uk: `\u0414\u0435\u043D\u044C ${day}`
        };
        await this.setObjectNotExistsAsync(dayPath, {
          type: "channel",
          common: { name: dayName },
          native: {}
        });
        const startIdx = day * 24;
        const endIdx = startIdx + 24;
        const forecastDate = new Date(data.hourly.time[startIdx]);
        const nameDay = forecastDate.toLocaleDateString(this.systemLang, { weekday: "long" });
        const dayDate = forecastDate.toLocaleDateString(this.systemLang);
        await this.createCustomState(`${dayPath}.name_day`, nameDay, "string", "text", "");
        await this.createCustomState(`${dayPath}.date`, dayDate, "string", `date.forecast.${day}`, "");
        for (const key in data.hourly) {
          if (key === "time") {
            continue;
          }
          const hourlyValues = data.hourly[key].slice(startIdx, endIdx);
          if (hourlyValues.length > 0) {
            const maxVal = Math.max(...hourlyValues);
            await this.extendOrCreateState(`${dayPath}.${key}_max`, maxVal, "value", `${key}_max`);
            if (key.includes("pollen")) {
              const pollenText = this.mapPollenToText(maxVal, t, key);
              await this.createCustomState(`${dayPath}.${key}_text`, pollenText, "string", "text", "");
            }
          }
        }
      }
    }
  }
  mapPollenToText(val, t, key) {
    if (!t.pollen) {
      return val.toString();
    }
    const k = key || "";
    if (k.includes("mugwort") || k.includes("ragweed")) {
      return val > 20 ? t.pollen.high : val > 5 ? t.pollen.moderate : val > 0 ? t.pollen.low : t.pollen.none;
    }
    return val > 50 ? t.pollen.high : val > 10 ? t.pollen.moderate : val > 0 ? t.pollen.low : t.pollen.none;
  }
  // Erstellt einen neuen Datenpunkt mit benutzerdefinierter Rolle und Einheit
  async createCustomState(id, val, type, role, unit) {
    if (!this.createdObjects.has(id)) {
      const displayUnit = unit ? import_units.unitTranslations[this.systemLang]?.[unit] ?? unit : unit;
      const idParts = id.split(".");
      const lastPart = idParts[idParts.length - 1] || id;
      const existingObj = await this.getObjectAsync(id);
      if (!existingObj) {
        this.log.debug(`createCustomState: Creating state ${id} (role: ${role})`);
        await this.setObjectNotExistsAsync(id, {
          type: "state",
          common: {
            name: this.getI18nObject(lastPart),
            type,
            role,
            read: true,
            unit: displayUnit,
            write: false
          },
          native: {}
        });
      } else if (existingObj.common && (existingObj.common.type !== type || existingObj.common.role !== role || (existingObj.common.unit || "") !== (displayUnit || ""))) {
        this.log.info(`[Weather] createCustomState: Correcting object definition for ${id}`);
        await this.extendObject(id, {
          common: {
            type,
            role,
            unit: displayUnit
          }
        });
      }
      this.createdObjects.add(id);
    }
    await this.setState(id, { val, ack: true });
  }
  // Erstellt oder aktualisiert einen Datenpunkt und weist automatisch Einheiten und Rollen zu
  async extendOrCreateState(id, val, role = "value", translationKey) {
    if (!this.createdObjects.has(id)) {
      let unit = "";
      const unitMap = this.cachedUnitMap || {};
      for (const k in unitMap) {
        if (id.includes(k)) {
          unit = unitMap[k];
          break;
        }
      }
      const displayUnit = unit ? import_units.unitTranslations[this.systemLang]?.[unit] ?? unit : unit;
      const idParts = id.split(".");
      const lastPart = idParts[idParts.length - 1] || id;
      const key = translationKey || lastPart;
      const expectedType = typeof val === "number" ? "number" : typeof val === "boolean" ? "boolean" : "string";
      const existingObj = await this.getObjectAsync(id);
      if (!existingObj) {
        this.log.debug(`extendOrCreateState: Creating state ${id} (role: ${role}, unit: ${displayUnit})`);
        await this.setObjectNotExistsAsync(id, {
          type: "state",
          common: {
            name: this.getI18nObject(key),
            type: expectedType,
            role,
            read: true,
            write: false,
            unit: displayUnit
          },
          native: {}
        });
      } else if (existingObj.common && (existingObj.common.type !== expectedType || existingObj.common.role !== role || (existingObj.common.unit || "") !== (displayUnit || ""))) {
        this.log.info(
          `[Weather] extendOrCreateState: Correcting object definition for ${id} (type: ${existingObj.common.type} \u2192 ${expectedType}, role/unit synced)`
        );
        await this.extendObject(id, {
          common: {
            type: expectedType,
            role,
            unit: displayUnit
          }
        });
      }
      this.createdObjects.add(id);
    }
    await this.setState(id, { val, ack: true });
  }
  // Generiert (oder leert) den Widget-HTML-State für einen Standort
  async updateWidgetHtml(loc, folderName) {
    const widgetStateId = `${folderName}.weather.htmlWidget`;
    if (loc.create_widget !== true) {
      const existing = await this.getStateAsync(widgetStateId);
      if (existing !== null && existing !== void 0) {
        await this.setState(widgetStateId, { val: "", ack: true });
      }
      return;
    }
    this.log.debug(`updateWidgetHtml: Generating widget HTML for ${folderName}`);
    try {
      await this.setObjectNotExistsAsync(widgetStateId, {
        type: "state",
        common: {
          name: this.getI18nObject("htmlWidget"),
          type: "string",
          role: "html",
          read: true,
          write: false
        },
        native: {}
      });
      const html = await (0, import_widget_html_creator.generateWeatherHtml)(
        {
          locationName: loc.name,
          folderName,
          daysCount: loc.daysCount ?? 6,
          hoursCount: loc.hoursCount ?? 6,
          fSizeTemp: loc.fSizeTemp ?? 40,
          fSizeAll: loc.fSizeAll ?? 15,
          fSizeDay: loc.fSizeDay ?? 15,
          fSizeHour: loc.fSizeHour ?? 15,
          adapterName: this.name,
          systemLang: this.systemLang
        },
        (relId) => this.getStateAsync(`${folderName}.${relId}`)
      );
      await this.setState(widgetStateId, { val: html, ack: true });
      this.log.debug(`updateWidgetHtml: Widget HTML updated for ${folderName}`);
    } catch (err) {
      this.log.error(`updateWidgetHtml: Failed for ${folderName}: ${err.message}`);
    }
  }
  // Bereinigt Intervalle beim Beenden des Adapters
  onUnload(callback) {
    this.log.debug("onUnload: Cleaning up intervals.");
    if (this.updateInterval) {
      this.clearTimeout(this.updateInterval);
    }
    if (this.pvService) {
      this.log.debug("onUnload: Stopping PV-Service.");
      this.pvService.destroy();
    }
    callback();
  }
}
if (require.main !== module) {
  module.exports = (options) => new OpenMeteoWeather(options);
} else {
  new OpenMeteoWeather();
}
//# sourceMappingURL=main.js.map
