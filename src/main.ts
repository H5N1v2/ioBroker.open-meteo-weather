import * as utils from '@iobroker/adapter-core';
import { weatherTranslations } from './lib/words';
import { translations } from './i18n';
import { fetchAllWeatherData } from './lib/api_caller';
import { PVService } from './lib/pv-service';
import {
	unitMapMetric,
	unitMapImperial,
	unitTranslations,
	convertToImperialUnits,
	getSnowfallLineOffset,
} from './lib/units';
import { getRole, ROLE_MAPPING_VERSION, MANAGED_ROLE_KEYS } from './lib/role_mapping';
import { generateWeatherHtml } from './lib/widget_html_creator';
import { parseCalendarDate } from './lib/timezone';
import * as SunCalc from 'suncalc';

class OpenMeteoWeather extends utils.Adapter {
	private updateInterval: ioBroker.Timeout | undefined = undefined;
	private pvService: PVService | undefined = undefined;
	private systemLang: string = 'de';
	private systemTimeZone: string = 'Europe/Berlin';

	// Cached values für Performance
	private cachedTranslations: any = null;
	private cachedUnitMap: Record<string, string> | null = null;
	private cachedIsImperial: boolean = false;

	// Objekt-Caching für bereits erstellte States (verhindert redundante DB-Zugriffe)
	private createdObjects = new Set<string>();

	// Update-Sperre um Überschneidungen zu verhindern
	private isUpdating = false;

	// System-Koordinaten aus ioBroker-Systemkonfiguration
	private systemLatitude: number | null = null;
	private systemLongitude: number | null = null;

	// Konstanten für Icon-Mapping
	private readonly WIND_DIRECTION_FILES = [
		'n.png',
		'no.png',
		'o.png',
		'so.png',
		's.png',
		'sw.png',
		'w.png',
		'nw.png',
	];
	private readonly MOON_PHASE_ICONS: Record<string, string> = {
		new_moon: 'nm.png',
		waxing_crescent: 'zsm.png',
		first_quarter: 'ev.png',
		waxing_gibbous: 'zdm.png',
		full_moon: 'vm.png',
		waning_gibbous: 'adm.png',
		last_quarter: 'lv.png',
		waning_crescent: 'asm.png',
	};

	// Initialisiert die Basisklasse des Adapters
	constructor(options: Partial<utils.AdapterOptions> = {}) {
		super({ ...options, name: 'open-meteo-weather' });
		this.on('ready', this.onReady.bind(this));
		this.on('unload', this.onUnload.bind(this));
	}

	// Holt die passende Übersetzung für Objektnamen aus den i18n Dateien
	private getI18nObject(key: string): ioBroker.StringOrTranslated {
		const obj: Record<string, string> = {};
		for (const lang in translations) {
			obj[lang] = translations[lang][key] || translations.en[key] || key;
		}
		return obj as ioBroker.StringOrTranslated;
	}

	private getTranslation(key: string): string {
		if (!translations) {
			return key;
		}
		return translations[this.systemLang]?.[key] || translations.en?.[key] || key;
	}

	// Wandelt Gradzahlen in Himmelsrichtungen als Text um
	private getWindDirection(deg: number): string {
		const directions = this.cachedTranslations.dirs || ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'];
		const index = Math.round(deg / 45) % 8;
		return directions[index];
	}

	// Liefert den Pfad zum passenden Icon für die Windrichtung
	private getWindDirectionIcon(deg: number): string {
		const index = Math.round(deg / 45) % 8;
		const useDirect2 = this.config.isWinddirection_icon;
		const subFolder = useDirect2 ? 'direct_2/' : '';
		return `/adapter/${this.name}/icons/wind_direction_icons/${subFolder}${this.WIND_DIRECTION_FILES[index]}`;
	}

	// Ermittelt basierend auf der Mondphase das passende Icon
	private getMoonPhaseIcon(phaseKey: string): string {
		const fileName = this.MOON_PHASE_ICONS[phaseKey] || 'nm.png';
		return `/adapter/${this.name}/icons/moon_phases/${fileName}`;
	}

	// Ermittelt basierend auf der Windgeschwindigkeit das passende Warn-Icon
	private getWindGustIcon(gusts: number): string {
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
	private calculateDewPoint(temp: number, humidity: number): number {
		const t = this.cachedIsImperial ? ((temp - 32) * 5) / 9 : temp;
		const rh = humidity / 100;
		const a = 17.625;
		const b = 243.04;
		const alpha = Math.log(rh) + (a * t) / (b + t);
		let dewPoint = (b * alpha) / (a - alpha);
		if (this.cachedIsImperial) {
			dewPoint = (dewPoint * 9) / 5 + 32;
		}
		return parseFloat(dewPoint.toFixed(1));
	}

	// Setzt die Grundeinstellungen beim Start und startet den Update-Zyklus
	private async onReady(): Promise<void> {
		this.log.debug('onReady: Adapter starting...');
		// --- Konfigurations-Migration für bestehende Installationen ---
		const locations = this.config.locations || [];
		let configChanged = false;

		for (const loc of locations) {
			// Prüfe jedes neue Feld und setze den Default, falls es fehlt
			if (loc.create_widget === undefined) {
				loc.create_widget = false;
				configChanged = true;
			}
			if (loc.daysCount === undefined) {
				loc.daysCount = 6;
				configChanged = true;
			}
			if (loc.hoursCount === undefined) {
				loc.hoursCount = 6;
				configChanged = true;
			}
			if (loc.fSizeTemp === undefined) {
				loc.fSizeTemp = 40;
				configChanged = true;
			}
			if (loc.fSizeAll === undefined) {
				loc.fSizeAll = 15;
				configChanged = true;
			}
			if (loc.fSizeDay === undefined) {
				loc.fSizeDay = 15;
				configChanged = true;
			}
			if (loc.fSizeHour === undefined) {
				loc.fSizeHour = 15;
				configChanged = true;
			}
		}

		if (configChanged) {
			this.log.info('Old configuration detected: Default values ​​for widget settings have been added.');
			await this.extendForeignObjectAsync(`system.adapter.${this.namespace}`, { native: { locations } });

			return;
		}
		// -------------------------------------------------------------
		try {
			const sysConfig = await this.getForeignObjectAsync('system.config');
			if (sysConfig && sysConfig.common) {
				this.systemLang = sysConfig.common.language || 'de';
				this.systemTimeZone = (sysConfig.common as any).timezone || 'Europe/Berlin';
				const sysLat = (sysConfig.common as any).latitude;
				const sysLon = (sysConfig.common as any).longitude;
				if (sysLat != null && sysLat !== '' && sysLon != null && sysLon !== '') {
					this.systemLatitude = parseFloat(sysLat);
					this.systemLongitude = parseFloat(sysLon);
				}
				this.log.debug(`onReady: System language: ${this.systemLang}, Timezone: ${this.systemTimeZone}`);
			}
			await this.extendForeignObjectAsync(this.namespace, {
				type: 'meta',
				common: {
					name: {
						en: 'Open-Meteo Weather Service',
						de: 'Open-Meteo Wetterdienst',
						pl: 'Usługa pogodowa Open-Meteo',
						ru: 'Сервис погоды Open-Meteo',
						it: 'Servizio meteo Open-Meteo',
						es: 'Servicio meteorológico Open-Meteo',
						'zh-cn': 'Open-Meteo 天气服务',
						fr: 'Service météo Open-Meteo',
						pt: 'Serviço meteorológico Open-Meteo',
						nl: 'Open-Meteo Weerdienst',
						uk: 'Сервіс погоди Open-Meteo',
					},
					type: 'meta.user',
				},
			});

			// Cache häufig verwendete Werte
			const config = this.config as any;
			this.cachedIsImperial = config.isImperial || false;
			this.cachedUnitMap = this.cachedIsImperial ? unitMapImperial : unitMapMetric;
			this.cachedTranslations = weatherTranslations[this.systemLang] || weatherTranslations.de;

			// Cleanup veralteter Standorte
			await this.cleanupDeletedLocations();

			// Info-Datenpunkt für letztes Update erstellen
			await this.setObjectNotExistsAsync('info', {
				type: 'channel',
				common: {
					name: {
						en: 'Information',
						de: 'Information',
						pl: 'Informacja',
						ru: 'Информация',
						it: 'Informazione',
						es: 'Información',
						'zh-cn': '信息',
						fr: 'Information',
						pt: 'Informação',
						nl: 'Informatie',
						uk: 'Інформація',
					},
				},
				native: {},
			});

			// 2. Den Datenpunkt lastUpdate erstellen
			await this.extendObject('info.lastUpdate_weather', {
				type: 'state',
				common: {
					name: {
						en: 'Last Update Weather Data',
						de: 'Letztes Update Wetterdaten',
						pl: 'Ostatnia aktualizacja danych pogodowych',
						ru: 'Последнее обновление данных о погоде',
						it: 'Ultimo aggiornamento dati meteo',
						es: 'Última actualización de datos meteorológicos',
						'zh-cn': '最后更新天气数据',
						fr: 'Dernière mise à jour des données météorologiques',
						pt: 'Última atualização dos dados meteorológicos',
						nl: 'Laatste update van de weersgegevens',
						uk: 'Останнє оновлення даних про погоду',
					},
					type: 'number',
					role: 'value.time',
					read: true,
					write: false,
				},
				native: {},
			});
		} catch (err: any) {
			this.log.error(`Initialization failed: ${err.message}`);
		}

		await this.migrateRolesIfNeeded();
		await this.updateData();

		const config = this.config as any;
		const minutes = parseInt(config.updateInterval) || 30;

		const scheduleNext = (): void => {
			const now = new Date();

			// nächster Slot
			const nextMinute = Math.ceil(now.getMinutes() / minutes) * minutes;

			const nextRun = new Date(now);
			nextRun.setSeconds(0, 0);

			if (nextMinute >= 60) {
				nextRun.setHours(nextRun.getHours() + 1);
				nextRun.setMinutes(3);
			} else {
				nextRun.setMinutes(nextMinute + 3);
			}
			// Schutz vor negativen Delays (z.B. bei Zeitumstellung oder Systemzeit-Sprüngen)
			let delay = nextRun.getTime() - now.getTime();
			if (delay < 1000) {
				// Falls der berechnete Zeitpunkt in der Vergangenheit liegt,
				// das Intervall auf die reguläre Wartezeit setzen
				delay = minutes * 60 * 1000;
			}

			this.log.info(`Next Weather update at ${nextRun.toLocaleTimeString()} (in ${Math.round(delay / 1000)}s)`);

			this.updateInterval = this.setTimeout(async () => {
				await this.updateData();
				scheduleNext();
			}, delay);
		};

		scheduleNext();

		this.log.debug(`onReady: Scheduled update every ${minutes} minutes (+3 min offset).`);

		if (this.config.enablePV) {
			this.log.info('PV Service is enabled, initializing...');
			try {
				this.pvService = new PVService(this);
				await this.pvService.init();
			} catch (err: any) {
				this.log.error(`Failed to initialize PV Service: ${err}`);
			}
		} else {
			// PV-Cleanup if PV is disabled
			this.log.info('PV Service is disabled, checking for cleanup...');
			try {
				await this.delObjectAsync('pv-forecast', { recursive: true });
				await this.delObjectAsync('info.lastUpdate_PV_Forecast');
				this.log.debug('PV-Forecast data points cleaned up.');
			} catch {
				//silent catch
			}
		}
	}

	private async cleanupDeletedLocations(): Promise<void> {
		this.log.debug('cleanupDeletedLocations: Starting cleanup check...');
		const config = this.config as any;
		const locations = config.locations || [];
		// Set für O(1) Lookup-Performance statt O(n) mit Array.includes
		const validFolders = new Set(locations.map((loc: any) => loc.name.replace(/[^a-zA-Z0-9]/g, '_')));

		const forecastDays = parseInt(config.forecastDays) || 1;
		const forecastHoursEnabled = config.forecastHoursEnabled || false;
		const airQualityEnabled = config.airQualityEnabled || false;
		const hoursLimit = parseInt(config.forecastHours) || 24;

		const allObjects = await this.getAdapterObjectsAsync();
		let deletedCount = 0;

		for (const objId in allObjects) {
			const parts = objId.split('.');
			if (parts.length > 2) {
				const folderName = parts[2];

				if (objId.endsWith('.info.lastUpdate')) {
					this.log.debug(`Clean up outdated state from previous version: ${objId}`);
					await this.delObjectAsync(objId);
					deletedCount++;
					continue;
				}

				// 1. Ganze Stadt gelöscht?
				if (folderName === 'pv-forecast' || folderName === 'info') {
					continue;
				}
				if (!validFolders.has(folderName)) {
					this.log.debug(`Delete outdated location:: ${folderName}`);
					await this.delObjectAsync(objId, { recursive: true });
					deletedCount++;
					continue;
				}

				// 2. Luftqualität deaktiviert?
				if (!airQualityEnabled && objId.includes(`${folderName}.air`)) {
					await this.delObjectAsync(objId, { recursive: true });
					deletedCount++;
					continue;
				}

				// 3. Stündliche Vorhersage komplett deaktiviert?
				if (!forecastHoursEnabled && objId.includes(`${folderName}.weather.forecast.hourly`)) {
					await this.delObjectAsync(objId, { recursive: true });
					deletedCount++;
					continue;
				}

				// 4. 15-Minuten-Vorhersage deaktiviert oder zu viele Datensätze?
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

				// 5. Zu viele normale Vorhersage-Tage? (dayX außerhalb von hourly)
				if (objId.includes(`${folderName}.weather.forecast.day`) && !objId.includes('.hourly.')) {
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

				// Punkt 5b: Zu viele Luftqualitäts-Vorhersage-Tage? ---
				if (objId.includes(`${folderName}.air.forecast.day`)) {
					const aqDayMatch = objId.match(/\.day(\d+)/);
					if (aqDayMatch) {
						const aqDayNum = parseInt(aqDayMatch[1]);
						const aqLimit = airQualityEnabled ? parseInt(config.airQualityForecastDays) || 0 : 0;

						if (aqDayNum >= aqLimit) {
							this.log.debug(
								`Correct outdated air quality forecast day: ${folderName}.air.forecast.day${aqDayNum}`,
							);
							await this.delObjectAsync(objId, { recursive: true });
							deletedCount++;
							continue;
						}
					}
				}

				// 6. Zu viele Stunden pro Tag?
				if (forecastHoursEnabled && objId.includes('.hourly.next_hours.hour')) {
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
	private async migrateRolesIfNeeded(): Promise<void> {
		const versionStateId = 'info.roleMappingVersion';
		const currentVersion = ROLE_MAPPING_VERSION;

		// Objekt für den Versions-State sicherstellen
		await this.extendObject(versionStateId, {
			type: 'state',
			common: {
				name: 'Role Mapping Version',
				type: 'number',
				role: 'value',
				read: true,
				write: false,
			},
			native: {},
		});

		// Gespeicherte Version lesen
		const versionState = await this.getStateAsync(versionStateId);
		const savedVersion = versionState ? (versionState.val as number) : 0;

		if (savedVersion >= currentVersion) {
			this.log.debug(`migrateRolesIfNeeded: Roles are up to date (v${currentVersion}), skipping.`);
			return;
		}

		this.log.info(
			`migrateRolesIfNeeded: Role mapping updated (v${savedVersion} → v${currentVersion}). Updating existing objects...`,
		);

		// Alle Adapter-Objekte holen und Rollen aktualisieren
		const allObjects = await this.getAdapterObjectsAsync();
		let updatedCount = 0;

		for (const objId in allObjects) {
			const obj = allObjects[objId];
			if (obj.type !== 'state') {
				continue;
			}

			// Den letzten Teil der ID als Key extrahieren
			// z.B. "myLocation.weather.current.temperature_2m" → "temperature_2m"
			const parts = objId.split('.');
			const key = parts[parts.length - 1];

			// Nur Keys migrieren, die getRole() auch wirklich kennt.
			// Custom-States (icon_url, weather_text, wind_direction_icon, etc.) werden übersprungen.
			if (!MANAGED_ROLE_KEYS.has(key)) {
				continue;
			}

			// Context aus dem Pfad ableiten
			let context: 'current' | 'daily' | 'hourly' = 'current';
			if (objId.includes('.forecast.day')) {
				context = 'daily';
			} else if (objId.includes('.forecast.hourly') || objId.includes('.forecast.15min')) {
				context = 'hourly';
			}

			// Index aus dem Pfad lesen (für daily: dayX, für hourly: hourX oder slotX)
			let index: number | undefined = undefined;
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

			const newRole = getRole(context, key, index);
			const currentRole = obj.common?.role;

			if (currentRole !== newRole) {
				this.log.debug(`migrateRolesIfNeeded: Updating role for ${objId}: "${currentRole}" → "${newRole}"`);
				await this.extendObject(objId, { common: { role: newRole } });
				updatedCount++;
			}
		}

		// Neue Version persistieren
		await this.setState(versionStateId, { val: currentVersion, ack: true });

		this.log.info(
			`migrateRolesIfNeeded: Done. ${updatedCount} object(s) updated to role mapping v${currentVersion}.`,
		);
	}

	// Steuert den Abruf der Wetterdaten und verteilt sie an die Verarbeitungsfunktionen
	private async updateData(): Promise<void> {
		// Überschneidungsschutz: Wenn bereits ein Update läuft, abbrechen
		if (this.isUpdating) {
			this.log.warn('Update skipped: Previous update is still running.');
			return;
		}

		this.isUpdating = true;
		this.log.debug('updateData: Starting data fetch for all locations...');

		try {
			const config = this.config as any;
			const locations = config.locations;

			if (!locations || !Array.isArray(locations) || locations.length === 0) {
				if (!this.config.enablePV) {
					this.log.warn(
						'No locations configured. Please add at least one weather location or enable PV-Forecast.',
					);
				} else {
					this.log.debug('Skipping weather update because no locations are defined (PV-Forecast is active).');
					await this.delObjectAsync('info.lastUpdate_weather');
				}
				return;
			}

			let processedLocations = 0;

			for (const loc of locations) {
				const folderName = loc.name.replace(/[^a-zA-Z0-9]/g, '_');

				// 1. Das Gerät (Device) für den Standort
				await this.setObjectNotExistsAsync(folderName, {
					type: 'device',
					common: {
						name: {
							en: 'location',
							de: 'Standort',
							ru: 'расположение',
							pt: 'localização',
							nl: 'locatie',
							fr: 'emplacement',
							it: 'posizione',
							es: 'ubicación',
							pl: 'lokalizacja',
							uk: 'місцезнаходження',
							'zh-cn': '地点',
						},
						desc: {
							en: 'Your configured location',
							de: 'Ihr konfigurierter Standort',
							ru: 'Ваше указанное местоположение',
							pt: 'Sua localização configurada',
							nl: 'Uw geconfigureerde locatie',
							fr: 'Votre emplacement configuré',
							it: 'La tua posizione configurata',
							es: 'Su ubicación configurada',
							pl: 'Twoja skonfigurowana lokalizacja',
							uk: 'Ваше налаштоване місцезнаходження',
							'zh-cn': '您配置的位置',
						},
					},
					native: {},
				});

				// 2. Kanäle (Channels)
				let channels = [
					{
						id: 'weather',
						name: {
							en: 'Weather',
							de: 'Wetter',
							pl: 'Pogoda',
							ru: 'Погода',
							it: 'Meteo',
							es: 'Clima',
							'zh-cn': '天气',
							fr: 'Météo',
							pt: 'Clima',
							nl: 'Weer',
							uk: 'Погода',
						},
					},
					{
						id: 'weather.current',
						name: {
							en: 'Current weather',
							de: 'Aktuelles Wetter',
							pl: 'Aktualna pogoda',
							ru: 'Текущая погода',
							it: 'Meteo attuale',
							es: 'Clima actual',
							'zh-cn': '当前天气',
							fr: 'Météo actuelle',
							pt: 'Clima atual',
							nl: 'Huidige weer',
							uk: 'Поточна погода',
						},
					},
					{
						id: 'weather.forecast',
						name: {
							en: 'Weather forecast',
							de: 'Wettervorhersage',
							pl: 'Prognoza pogody',
							ru: 'Прогноз pogody',
							it: 'Previsioni meteo',
							es: 'Pronóstico del tiempo',
							'zh-cn': '天气预报',
							fr: 'Prévisions météo',
							pt: 'Previsão do tempo',
							nl: 'Weersverwachting',
							uk: 'Прогноз погоди',
						},
					},
					{
						id: 'air',
						name: {
							en: 'Air quality',
							de: 'Luftqualität',
							pl: 'Jakość powietrza',
							ru: 'Качество воздуха',
							it: "Qualità dell'aria",
							es: 'Calidad del aire',
							'zh-cn': '空气质量',
							fr: "Qualité de l'air",
							pt: 'Qualidade do ar',
							nl: 'Luchtkwaliteit',
							uk: 'Якість повітря',
						},
					},
					{
						id: 'air.current',
						name: {
							en: 'Current air quality',
							de: 'Aktuelle Luftqualität',
							pl: 'Aktualna jakość powietrza',
							ru: 'Текущее качество воздуха',
							it: "Qualità dell'aria attuale",
							es: 'Calidad del aire actual',
							'zh-cn': '当前空气质量',
							fr: "Qualité de l'air actuelle",
							pt: 'Qualidade do ar atual',
							nl: 'Huidige luchtkwaliteit',
							uk: 'Поточна якість повітря',
						},
					},
					{
						id: 'air.forecast',
						name: {
							en: 'Air quality forecast',
							de: 'Luftqualitäts-Vorhersage',
							pl: 'Prognoza jakości powietrza',
							ru: 'Прогноз качества воздуха',
							it: "Previsioni qualità dell'aria",
							es: 'Pronóstico de calidad del aire',
							'zh-cn': '空气质量預報',
							fr: "Prévisions qualité de l'air",
							pt: 'Previsão de qualidade do ar',
							nl: 'Luchtkwaliteit verwachting',
							uk: 'Прогноз якості повітря',
						},
					},
				];
				if (!config.airQualityEnabled) {
					this.log.debug(`Skipping air quality channels for ${loc.name} because it is disabled in config`);
					channels = channels.filter(chan => !chan.id.startsWith('air'));
				}

				for (const chan of channels) {
					await this.setObjectNotExistsAsync(`${folderName}.${chan.id}`, {
						type: 'channel',
						common: { name: chan.name },
						native: {},
					});
				}

				// Koordinaten prüfen und ggf. Systemkonfiguration verwenden
				let latitude: number = loc.latitude;
				let longitude: number = loc.longitude;
				const latMissing = loc.latitude == null || loc.latitude === '' || isNaN(Number(loc.latitude));
				const lonMissing = loc.longitude == null || loc.longitude === '' || isNaN(Number(loc.longitude));

				if (latMissing || lonMissing) {
					this.log.debug('longitude and/or latitude not set, try loading system configuration');
					if (this.systemLatitude != null && this.systemLongitude != null) {
						latitude = this.systemLatitude;
						longitude = this.systemLongitude;
						this.log.info(
							`Update: Using system coordinates for location "${loc.name}": ${latitude}/${longitude}`,
						);
					} else {
						this.log.error(
							'Please set the longitude and latitude manual in the adapter or in your system configuration!',
						);
						continue;
					}
				}

				this.log.debug(`updateData: Fetching data for ${loc.name} (${latitude}/${longitude})`);

				const data = await fetchAllWeatherData(
					{
						latitude: latitude,
						longitude: longitude,
						forecastDays: config.forecastDays || 7,
						forecastHours: config.forecastHours || 1,
						forecastHoursEnabled: config.forecastHoursEnabled || false,
						forecast15Enabled: config.forecast15Enabled || false,
						forecast15: config.forecast15 || 4,
						airQualityEnabled: config.airQualityEnabled || false,
						airQualityForecastDays: parseInt(config.airQualityForecastDays) || 0,
						timezone: loc.timezone || this.systemTimeZone,
						isImperial: config.isImperial || false,
					},
					this.log,
				);

				if (this.cachedIsImperial && data.weather) {
					// Align pressure (hPa) and snow depth (ft) with the imperial labels (inHg, inch)
					convertToImperialUnits(data.weather);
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

				// ---- Widget HTML generieren ----
				await this.updateWidgetHtml(loc, folderName);

				if (data.weather || data.air) {
					processedLocations++;
				}
			}
			this.log.debug('updateData: All Weather locations processed successfully.');

			// Zeitstempel nur setzen, wenn mindestens ein Standort erfolgreich war
			if (processedLocations > 0) {
				await this.setState('info.lastUpdate_weather', { val: new Date().getTime(), ack: true });
			} else {
				this.log.warn('No weather location could be updated; leaving info.lastUpdate_weather unchanged.');
			}
		} catch (error: any) {
			this.log.error(`Retrieval failed: ${error.message}`);
		} finally {
			// Update-Sperre immer freigeben, auch bei Fehler
			this.isUpdating = false;
		}
	}

	// Verarbeitet aktuelle Wetterdaten sowie die tägliche Vorhersage inkl. lokaler Monddaten
	private async processWeatherData(data: any, locationPath: string, lat: number, lon: number): Promise<void> {
		const t = this.cachedTranslations;

		if (data.current) {
			const isDay = data.current.is_day;
			const root = `${locationPath}.weather.current`;

			if (
				typeof data.current.temperature_2m === 'number' &&
				typeof data.current.relative_humidity_2m === 'number'
			) {
				const dp = this.calculateDewPoint(data.current.temperature_2m, data.current.relative_humidity_2m);
				// Wir nutzen getRole, damit auch hier die Logik (Stunde 0 vs andere) greift
				const dpRole = getRole('current', 'dew_point_2m');

				await this.extendOrCreateState(`${root}.dew_point_2m`, dp, dpRole, 'dew_point_2m');
			}

			for (const key in data.current) {
				let val = data.current[key];
				if (key === 'time' && typeof val === 'string') {
					val = new Date(val).toLocaleString(this.systemLang, {
						day: '2-digit',
						month: '2-digit',
						year: 'numeric',
						hour: '2-digit',
						minute: '2-digit',
						hour12: this.systemLang === 'en',
					});
				}
				const role = getRole('current', key);
				await this.extendOrCreateState(`${root}.${key}`, val, role, key);

				if (key === 'weather_code') {
					await this.createCustomState(`${root}.weather_text`, t.codes[val] || '?', 'string', 'text', '');

					// Konfiguration auslesen
					const useNightBright = this.config.isNight_icon;
					const useAnimated = this.config.select_icon === 0;

					// Icon Pfad Logik
					const iconPath = useAnimated
						? `/adapter/${this.name}/icons/animated/${isDay === 1 ? 'day' : 'night'}/${val}.svg`
						: isDay === 1
							? `/adapter/${this.name}/icons/weather_icons/${val}.png`
							: useNightBright
								? `/adapter/${this.name}/icons/night_bright/${val}nh.png`
								: `/adapter/${this.name}/icons/night_dark/${val}n.png`;

					await this.createCustomState(`${root}.icon_url`, iconPath, 'string', 'weather.icon', '');
				}
				if (key === 'wind_direction_10m' && typeof val === 'number') {
					await this.createCustomState(
						`${root}.wind_direction_text`,
						this.getWindDirection(val),
						'string',
						'text',
						'',
					);
					await this.createCustomState(
						`${root}.wind_direction_icon`,
						this.getWindDirectionIcon(val),
						'string',
						'weather.icon.wind',
						'',
					);
				}
				if (key === 'wind_gusts_10m' && typeof val === 'number') {
					await this.createCustomState(
						`${root}.wind_gust_icon`,
						this.getWindGustIcon(val),
						'string',
						'weather.icon.wind',
						'',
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
					pl: `Dzień ${i}`,
					ru: `День ${i}`,
					it: `Giorno ${i}`,
					es: `Día ${i}`,
					'zh-cn': `第 ${i} 天`,
					fr: `Jour ${i}`,
					pt: `Dia ${i}`,
					nl: `Dag ${i}`,
					uk: `День ${i}`,
				};

				// Ordner für Wetter-Tagesvorhersage
				await this.setObjectNotExistsAsync(`${locationPath}.weather.forecast.${dayId}`, {
					type: 'channel',
					common: { name: dayName },
					native: {},
				});

				// Berechnung der Monddaten für diesen Tag (lokal via SunCalc)
				const forecastDate = new Date(data.daily.time[i]);
				// Kalenderdatum zeitzonenunabhängig (für Wochentag und time-State)
				const calendarDate = parseCalendarDate(data.daily.time[i]);
				const moonTimes = SunCalc.getMoonTimes(forecastDate, lat, lon);
				const moonIllumination = SunCalc.getMoonIllumination(forecastDate);

				// Mondaufgang und -untergang formatieren
				const mRise = moonTimes.rise
					? moonTimes.rise.toLocaleTimeString(this.systemLang, {
							hour: '2-digit',
							minute: '2-digit',
							hour12: this.systemLang === 'en',
						})
					: '--:--';
				const mSet = moonTimes.set
					? moonTimes.set.toLocaleTimeString(this.systemLang, {
							hour: '2-digit',
							minute: '2-digit',
							hour12: this.systemLang === 'en',
						})
					: '--:--';

				await this.createCustomState(`${dayPath}.moonrise`, mRise, 'string', 'value', '');
				await this.createCustomState(`${dayPath}.moonset`, mSet, 'string', 'value', '');

				// Mondphase in Text umwandeln (nutzt Übersetzung aus words.ts)
				const phaseValue = moonIllumination.phase;
				let phaseKey = '';

				if (phaseValue < 0.02 || phaseValue > 0.98) {
					phaseKey = 'new_moon';
				} else if (phaseValue >= 0.02 && phaseValue < 0.23) {
					phaseKey = 'waxing_crescent';
				} else if (phaseValue >= 0.23 && phaseValue < 0.27) {
					phaseKey = 'first_quarter'; // Zentriert um 0.25
				} else if (phaseValue >= 0.27 && phaseValue < 0.48) {
					phaseKey = 'waxing_gibbous';
				} else if (phaseValue >= 0.48 && phaseValue < 0.52) {
					phaseKey = 'full_moon'; // Zentriert um 0.50
				} else if (phaseValue >= 0.52 && phaseValue < 0.73) {
					phaseKey = 'waning_gibbous';
				} else if (phaseValue >= 0.73 && phaseValue < 0.77) {
					phaseKey = 'last_quarter'; // Zentriert um 0.75
				} else {
					phaseKey = 'waning_crescent';
				}

				const phaseText = t.moon_phases ? t.moon_phases[phaseKey] : phaseKey;
				await this.createCustomState(`${dayPath}.moon_phase_text`, phaseText, 'string', 'text', '');
				await this.createCustomState(
					`${dayPath}.moon_phase_val`,
					parseFloat(phaseValue.toFixed(2)),
					'number',
					'value',
					'',
				);

				// Erstellt Icon-URL für die Mondphase
				await this.createCustomState(
					`${dayPath}.moon_phase_icon`,
					this.getMoonPhaseIcon(phaseKey),
					'string',
					'url',
					'',
				);
				const sunTimes = SunCalc.getTimes(forecastDate, lat, lon);
				const solarNoon = sunTimes.solarNoon
					? sunTimes.solarNoon.toLocaleTimeString(this.systemLang, {
							hour: '2-digit',
							minute: '2-digit',
							hour12: this.systemLang === 'en',
						})
					: '--:--';

				await this.createCustomState(`${dayPath}.solar_noon`, solarNoon, 'string', 'value', '');

				// Name des Tages: Wochentag (zeitzonenunabhängig über das Kalenderdatum)
				const nameDay = calendarDate.toLocaleDateString(this.systemLang, {
					weekday: 'long',
					timeZone: 'UTC',
				});
				await this.createCustomState(`${dayPath}.name_day`, nameDay, 'string', 'text', '');

				for (const key in data.daily) {
					let val = data.daily[key][i];
					if (key === 'time' && typeof val === 'string') {
						val = calendarDate.toLocaleDateString(this.systemLang, {
							day: '2-digit',
							month: '2-digit',
							year: 'numeric',
							timeZone: 'UTC',
						});
					}
					if (key === 'sunshine_duration' && typeof val === 'number') {
						val = parseFloat((val / 3600).toFixed(2));
					}
					if ((key === 'sunrise' || key === 'sunset') && typeof val === 'string') {
						val = new Date(val).toLocaleTimeString(this.systemLang, {
							hour: '2-digit',
							minute: '2-digit',
							hour12: this.systemLang === 'en',
						});
					}

					const role = getRole('daily', key, i);
					await this.extendOrCreateState(`${dayPath}.${key}`, val, role, key);

					if (key === 'wind_direction_10m_dominant' && typeof val === 'number') {
						await this.createCustomState(
							`${dayPath}.wind_direction_text`,
							this.getWindDirection(val),
							'string',
							'text',
							'',
						);
						await this.createCustomState(
							`${dayPath}.wind_direction_icon`,
							this.getWindDirectionIcon(val),
							'string',
							'url',
							'',
						);
					}
					if (key === 'wind_gusts_10m_max' && typeof val === 'number') {
						await this.createCustomState(
							`${dayPath}.wind_gust_icon`,
							this.getWindGustIcon(val),
							'string',
							'url',
							'',
						);
					}
					if (key === 'weather_code') {
						await this.createCustomState(
							`${dayPath}.weather_text`,
							t.codes[val] || '?',
							'string',
							'text',
							'',
						);
						await this.createCustomState(
							`${dayPath}.icon_url`,
							this.config.select_icon === 0
								? `/adapter/${this.name}/icons/animated/day/${val}.svg`
								: `/adapter/${this.name}/icons/weather_icons/${val}.png`,
							'string',
							`weather.icon.forecast.${i}`,
							'',
						);
					}
				}
			}
		}
	}

	// Verarbeitet die 15-Minuten-Vorhersagedaten
	private async processForecast15Data(data: any, locationPath: string): Promise<void> {
		const t = this.cachedTranslations;
		const config = this.config as any;
		const f15Limit = parseInt(config.forecast15) || 4;

		if (!data || !data.time || !Array.isArray(data.time)) {
			this.log.warn(`processForecast15Data: No valid minutely_15 data for ${locationPath}`);
			return;
		}

		// Haupt-Channel: 15min-Vorhersage
		await this.setObjectNotExistsAsync(`${locationPath}.weather.forecast.15min`, {
			type: 'channel',
			common: {
				name: {
					en: '15-Minutes-Forecast',
					de: '15-Minuten-Vorhersage',
					pl: 'Prognoza 15-minutowa',
					ru: '15-минутный прогноз',
					it: 'Previsioni 15 minuti',
					es: 'Pronóstico de 15 minutos',
					'zh-cn': '15分钟预报',
					fr: 'Prévisions 15 minutes',
					pt: 'Previsão de 15 minutos',
					nl: '15-minuten verwachting',
					uk: '15-хвилинний прогноз',
				},
			},
			native: {},
		});

		for (let i = 0; i < data.time.length; i++) {
			if (i >= f15Limit) {
				break;
			}

			const slotPath = `${locationPath}.weather.forecast.15min.${i}`;

			// Sub-Channel je Datensatz (0, 1, 2, ...)
			await this.setObjectNotExistsAsync(slotPath, {
				type: 'channel',
				common: {
					name: {
						en: `Dataset ${i + 1}`,
						de: `Datensatz ${i + 1}`,
						pl: `Zestaw danych ${i + 1}`,
						ru: `Набор данных ${i + 1}`,
						it: `Set di dati ${i + 1}`,
						es: `Conjunto de datos ${i + 1}`,
						'zh-cn': `数据集 ${i + 1}`,
						fr: `Jeu de données ${i + 1}`,
						pt: `Conjunto de dados ${i + 1}`,
						nl: `Dataset ${i + 1}`,
						uk: `Набір даних ${i + 1}`,
					},
				},
				native: {},
			});

			// Zeit als Unix-Timestamp (date) und formatierte Uhrzeit (time) schreiben
			const rawTime = data.time[i];
			if (typeof rawTime === 'string') {
				const dateObj = new Date(rawTime);
				const dateTs = dateObj.getTime();
				const timeStr = dateObj.toLocaleTimeString(this.systemLang, {
					hour: '2-digit',
					minute: '2-digit',
					hour12: this.systemLang === 'en',
				});
				const dateStr = dateObj.toLocaleDateString(this.systemLang, {
					day: '2-digit',
					month: '2-digit',
					year: 'numeric',
				});
				await this.extendOrCreateState(`${slotPath}.date`, dateTs, 'value.time', 'date');
				await this.extendOrCreateState(`${slotPath}.time`, timeStr, 'value', 'time');
				await this.extendOrCreateState(`${slotPath}.date_text`, dateStr, 'value', 'date');
			}

			// Alle anderen Keys des minutely_15 Datensatzes
			for (const key in data) {
				if (key === 'time') {
					continue; // Zeit bereits oben behandelt
				}

				let val = data[key][i];
				if (key === 'sunshine_duration' && typeof val === 'number') {
					val = parseFloat((val / 3600).toFixed(2));
				}
				const role = getRole('hourly', key, i);
				await this.extendOrCreateState(`${slotPath}.${key}`, val, role, key);

				if (key === 'weather_code' && val !== undefined) {
					await this.createCustomState(`${slotPath}.weather_text`, t.codes[val] || '?', 'string', 'text', '');
					const useAnimated = this.config.select_icon === 0;
					const useNightBright = this.config.isNight_icon;
					const isDaySlot = data.is_day ? data.is_day[i] : 1;
					const iconPath = useAnimated
						? `/adapter/${this.name}/icons/animated/${isDaySlot === 1 ? 'day' : 'night'}/${val}.svg`
						: isDaySlot === 1
							? `/adapter/${this.name}/icons/weather_icons/${val}.png`
							: useNightBright
								? `/adapter/${this.name}/icons/night_bright/${val}nh.png`
								: `/adapter/${this.name}/icons/night_dark/${val}n.png`;
					await this.createCustomState(
						`${slotPath}.icon_url`,
						iconPath,
						'string',
						`weather.icon.forecast.${i}`,
						'',
					);
				}
				if (key === 'wind_direction_10m' && typeof val === 'number') {
					await this.createCustomState(
						`${slotPath}.wind_direction_text`,
						this.getWindDirection(val),
						'string',
						'text',
						'',
					);
					await this.createCustomState(
						`${slotPath}.wind_direction_icon`,
						this.getWindDirectionIcon(val),
						'string',
						'weather.icon.wind',
						'',
					);
				}
				if (key === 'wind_gusts_10m' && typeof val === 'number') {
					await this.createCustomState(
						`${slotPath}.wind_gust_icon`,
						this.getWindGustIcon(val),
						'string',
						'weather.icon.wind',
						'',
					);
				}
			}
		}
	}

	// Verarbeitet die stündlichen Vorhersagedaten
	private async processForecastHoursData(data: any, locationPath: string): Promise<void> {
		const t = this.cachedTranslations;
		const config = this.config as any;
		const hoursPer_h_Limit = parseInt(config.forecastHours) || 24;

		if (data.hourly && data.hourly.time) {
			const isDay = data.hourly.is_day;
			await this.setObjectNotExistsAsync(`${locationPath}.weather.forecast.hourly`, {
				type: 'channel',
				common: {
					name: {
						en: 'Hourly forecast',
						de: 'Stündliche Vorhersage',
						pl: 'Prognoza godzinowa',
						ru: 'Почасовой прогноз',
						it: 'Previsioni orarie',
						es: 'Pronóstico por hora',
						'zh-cn': '每小时预报',
						fr: 'Prévisions horaires',
						pt: 'Previsão horária',
						nl: 'Uurlijkse verwachting',
						uk: 'Погодинний прогноз',
					},
				},
				native: {},
			});

			// 2. Kanal für 'next_hours'
			await this.setObjectNotExistsAsync(`${locationPath}.weather.forecast.hourly.next_hours`, {
				type: 'channel',
				common: {
					name: {
						en: 'Next hours',
						de: 'Kommende Stunden',
						pl: 'Najbliższe godziny',
						ru: 'Ближайшие часы',
						it: 'Prossime ore',
						es: 'Próximas horas',
						'zh-cn': '接下来的几小时',
						fr: 'Heures suivantes',
						pt: 'Próximas horas',
						nl: 'Komende uren',
						uk: 'Найближчі години',
					},
				},
				native: {},
			});
			for (let i = 0; i < data.hourly.time.length; i++) {
				if (i < hoursPer_h_Limit) {
					const hourPath = `${locationPath}.weather.forecast.hourly.next_hours.hour${i}`;
					await this.setObjectNotExistsAsync(hourPath, {
						type: 'channel',
						common: {
							name: {
								en: `Hour ${i}`,
								de: `Stunde ${i}`,
								pl: `Godzina ${i}`,
								ru: `Час ${i}`,
								it: `Ora ${i}`,
								es: `Hora ${i}`,
								'zh-cn': `小时 ${i}`,
								fr: `Heure ${i}`,
								pt: `Hora ${i}`,
								nl: `Uur ${i}`,
								uk: `Година ${i}`,
							},
						},
						native: {},
					});
					for (const key in data.hourly) {
						let val = data.hourly[key][i];
						if (key === 'time' && typeof val === 'string') {
							const dateObj = new Date(val);
							// Datum als Unix-Timestamp in separaten Datenpunkt
							await this.extendOrCreateState(`${hourPath}.date`, dateObj.getTime(), 'value.time');
							// Zeit (nur Uhrzeit)
							val = dateObj.toLocaleTimeString(this.systemLang, {
								hour: '2-digit',
								minute: '2-digit',
								hour12: this.systemLang === 'en',
							});
						}
						if (key === 'sunshine_duration' && typeof val === 'number') {
							val = parseFloat((val / 3600).toFixed(2));
						}
						const role = getRole('hourly', key, i);
						await this.extendOrCreateState(`${hourPath}.${key}`, val, role, key);

						if (key === 'snowfall_height' && typeof val === 'number') {
							const currentPrecip = data.hourly.precipitation ? data.hourly.precipitation[i] : 0;

							let finalValue = 0;

							// Logik: Nur wenn Niederschlag > 0 UND die Höhe nicht negativ ist
							if (currentPrecip > 0 && val >= 0) {
								finalValue = val;
							} else {
								const freezingLevel = data.hourly.freezing_level_height
									? data.hourly.freezing_level_height[i]
									: 0;

								finalValue = Math.max(0, freezingLevel - getSnowfallLineOffset(this.cachedIsImperial));
							}

							await this.createCustomState(
								`${hourPath}.snowfall_height`,
								finalValue,
								'number',
								role,
								this.cachedUnitMap?.snowfall_height ?? '',
							);
						}

						if (key === 'weather_code') {
							await this.createCustomState(
								`${hourPath}.weather_text`,
								t.codes[val] || '?',
								'string',
								'text',
								'',
							);

							// Vorbereitungen Icon-Logik
							const currentIsDayh = isDay ? isDay[i] : 1; // 1 = Tag, 0 = Nacht
							const useNightBright = this.config.isNight_icon;
							const useAnimated = this.config.select_icon === 0;

							// Kombinierte Pfad-Logik für stündliche Icons
							const iconPathHourly = useAnimated
								? `/adapter/${this.name}/icons/animated/${currentIsDayh === 1 ? 'day' : 'night'}/${val}.svg`
								: currentIsDayh === 1
									? `/adapter/${this.name}/icons/weather_icons/${val}.png`
									: useNightBright
										? `/adapter/${this.name}/icons/night_bright/${val}nh.png`
										: `/adapter/${this.name}/icons/night_dark/${val}n.png`;

							//await this.createCustomState(`${hourPath}.icon_url`, iconPathHourly, 'string', 'url', '');
							const iconRole = `weather.icon.forecast.${i}`;
							await this.createCustomState(
								`${hourPath}.icon_url`,
								iconPathHourly,
								'string',
								iconRole,
								'',
							);
						}
						if (key === 'wind_direction_10m' && typeof val === 'number') {
							await this.createCustomState(
								`${hourPath}.wind_direction_text`,
								this.getWindDirection(val),
								'string',
								'text',
								'',
							);
							await this.createCustomState(
								`${hourPath}.wind_direction_icon`,
								this.getWindDirectionIcon(val),
								'string',
								'url',
								'',
							);
						}
						if (key === 'wind_gusts_10m' && typeof val === 'number') {
							await this.createCustomState(
								`${hourPath}.wind_gust_icon`,
								this.getWindGustIcon(val),
								'string',
								'url',
								'',
							);
						}
					}
				}
			}
		}
	}

	// Verarbeitet Daten zur Luftqualität und Pollenbelastung
	private async processAirQualityData(data: any, locationPath: string): Promise<void> {
		const t = this.cachedTranslations;
		const config = this.config as any;
		const aqForecastDays = parseInt(config.airQualityForecastDays) || 0;

		// 1. Current
		if (data.current) {
			const root = `${locationPath}.air.current`;
			for (const key in data.current) {
				let val = data.current[key];
				if (key === 'time' && typeof val === 'string') {
					val = new Date(val).toLocaleString(this.systemLang, {
						day: '2-digit',
						month: '2-digit',
						year: 'numeric',
						hour: '2-digit',
						minute: '2-digit',
						hour12: this.systemLang === 'en',
					});
				}
				const role = getRole('current', key);
				await this.extendOrCreateState(`${root}.${key}`, val, role, key);

				if (key.includes('pollen')) {
					const pollenText = this.mapPollenToText(val, t, key);
					await this.createCustomState(`${root}.${key}_text`, pollenText, 'string', 'text', '');
				}
			}
		}

		if (data.hourly && data.hourly.time && aqForecastDays > 0) {
			for (let day = 0; day < aqForecastDays; day++) {
				const dayPath = `${locationPath}.air.forecast.day${day}`;

				// Intermediate Objects (Channels)
				const dayName = {
					en: `Day ${day}`,
					de: `Tag ${day}`,
					pl: `Dzień ${day}`,
					ru: `День ${day}`,
					it: `Giorno ${day}`,
					es: `Día ${day}`,
					'zh-cn': `第 ${day} 天`,
					fr: `Jour ${day}`,
					pt: `Dia ${day}`,
					nl: `Dag ${day}`,
					uk: `День ${day}`,
				};

				// Sicher stellen, dass der Ordner für diesen Tag existiert
				await this.setObjectNotExistsAsync(dayPath, {
					type: 'channel',
					common: { name: dayName },
					native: {},
				});

				const startIdx = day * 24;
				const endIdx = startIdx + 24;

				// --- Wochentag und Datum vorbereiten ---
				const forecastDate = new Date(data.hourly.time[startIdx]);
				const nameDay = forecastDate.toLocaleDateString(this.systemLang, { weekday: 'long' });
				const dayDate = forecastDate.toLocaleDateString(this.systemLang);

				// States für Zeit/Tag schreiben
				await this.createCustomState(`${dayPath}.name_day`, nameDay, 'string', 'text', '');
				await this.createCustomState(`${dayPath}.date`, dayDate, 'string', `date.forecast.${day}`, '');

				for (const key in data.hourly) {
					if (key === 'time') {
						continue;
					}

					const hourlyValues = data.hourly[key].slice(startIdx, endIdx);
					if (hourlyValues.length > 0) {
						const maxVal = Math.max(...hourlyValues);
						await this.extendOrCreateState(`${dayPath}.${key}_max`, maxVal, 'value', `${key}_max`);

						if (key.includes('pollen')) {
							const pollenText = this.mapPollenToText(maxVal, t, key);
							await this.createCustomState(`${dayPath}.${key}_text`, pollenText, 'string', 'text', '');
						}
					}
				}
			}
		}
	}

	private mapPollenToText(val: number, t: any, key?: string): string {
		if (!t.pollen) {
			return val.toString();
		}

		const k = key || '';

		if (k.includes('mugwort') || k.includes('ragweed')) {
			return val > 20 ? t.pollen.high : val > 5 ? t.pollen.moderate : val > 0 ? t.pollen.low : t.pollen.none;
		}

		return val > 50 ? t.pollen.high : val > 10 ? t.pollen.moderate : val > 0 ? t.pollen.low : t.pollen.none;
	}

	// Erstellt einen neuen Datenpunkt mit benutzerdefinierter Rolle und Einheit
	private async createCustomState(
		id: string,
		val: ioBroker.StateValue,
		type: ioBroker.CommonType,
		role: string,
		unit: string,
	): Promise<void> {
		// Objekt-Caching: Nur prüfen/erstellen, wenn noch nicht im Set vorhanden
		if (!this.createdObjects.has(id)) {
			const displayUnit = unit ? (unitTranslations[this.systemLang]?.[unit] ?? unit) : unit;
			const idParts = id.split('.');
			const lastPart = idParts[idParts.length - 1] || id;

			const existingObj = await this.getObjectAsync(id);

			if (!existingObj) {
				this.log.debug(`createCustomState: Creating state ${id} (role: ${role})`);
				await this.setObjectNotExistsAsync(id, {
					type: 'state',
					common: {
						name: this.getI18nObject(lastPart),
						type,
						role,
						read: true,
						unit: displayUnit,
						write: false,
					},
					native: {},
				});
			} else if (
				existingObj.common &&
				(existingObj.common.type !== type ||
					existingObj.common.role !== role ||
					(existingObj.common.unit || '') !== (displayUnit || ''))
			) {
				this.log.info(`[Weather] createCustomState: Correcting object definition for ${id}`);
				await this.extendObject(id, {
					common: {
						type,
						role,
						unit: displayUnit,
					},
				});
			}

			this.createdObjects.add(id);
		}
		await this.setState(id, { val, ack: true });
	}

	// Erstellt oder aktualisiert einen Datenpunkt und weist automatisch Einheiten und Rollen zu
	private async extendOrCreateState(
		id: string,
		val: ioBroker.StateValue,
		role: string = 'value',
		translationKey?: string,
	): Promise<void> {
		// Obj.-Caching
		if (!this.createdObjects.has(id)) {
			let unit = '';
			const unitMap = this.cachedUnitMap || {};
			for (const k in unitMap) {
				if (id.includes(k)) {
					unit = unitMap[k];
					break;
				}
			}

			const displayUnit = unit ? (unitTranslations[this.systemLang]?.[unit] ?? unit) : unit;
			const idParts = id.split('.');
			const lastPart = idParts[idParts.length - 1] || id;
			const key = translationKey || lastPart;

			// Typ ermitteln
			const expectedType = typeof val === 'number' ? 'number' : typeof val === 'boolean' ? 'boolean' : 'string';

			// Prüfen, ob existiert
			const existingObj = await this.getObjectAsync(id);

			if (!existingObj) {
				this.log.debug(`extendOrCreateState: Creating state ${id} (role: ${role}, unit: ${displayUnit})`);
				await this.setObjectNotExistsAsync(id, {
					type: 'state',
					common: {
						name: this.getI18nObject(key),
						type: expectedType,
						role: role,
						read: true,
						write: false,
						unit: displayUnit,
					},
					native: {},
				});
			} else if (
				existingObj.common &&
				(existingObj.common.type !== expectedType ||
					existingObj.common.role !== role ||
					(existingObj.common.unit || '') !== (displayUnit || ''))
			) {
				// FIX! Typ, Rolle und Einheit an die aktuelle Definition angleichen
				this.log.info(
					`[Weather] extendOrCreateState: Correcting object definition for ${id} (type: ${existingObj.common.type} → ${expectedType}, role/unit synced)`,
				);
				await this.extendObject(id, {
					common: {
						type: expectedType as ioBroker.CommonType,
						role: role,
						unit: displayUnit,
					},
				});
			}

			this.createdObjects.add(id);
		}
		// Den Wert am Ende wie gewohnt wegschreiben
		await this.setState(id, { val, ack: true });
	}

	// Generiert (oder leert) den Widget-HTML-State für einen Standort
	private async updateWidgetHtml(loc: any, folderName: string): Promise<void> {
		const widgetStateId = `${folderName}.weather.htmlWidget`;

		if (loc.create_widget !== true) {
			// Widget deaktiviert – vorhandenen State leeren, damit VIS2 nichts mehr anzeigt
			const existing = await this.getStateAsync(widgetStateId);
			if (existing !== null && existing !== undefined) {
				await this.setState(widgetStateId, { val: '', ack: true });
			}
			return;
		}

		this.log.debug(`updateWidgetHtml: Generating widget HTML for ${folderName}`);

		try {
			await this.setObjectNotExistsAsync(widgetStateId, {
				type: 'state',
				common: {
					name: this.getI18nObject('htmlWidget'),
					type: 'string',
					role: 'html',
					read: true,
					write: false,
				},
				native: {},
			});

			const html = await generateWeatherHtml(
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
					systemLang: this.systemLang,
				},
				(relId: string) => this.getStateAsync(`${folderName}.${relId}`),
			);

			await this.setState(widgetStateId, { val: html, ack: true });
			this.log.debug(`updateWidgetHtml: Widget HTML updated for ${folderName}`);
		} catch (err: any) {
			this.log.error(`updateWidgetHtml: Failed for ${folderName}: ${err.message}`);
		}
	}

	// Bereinigt Intervalle beim Beenden des Adapters
	private onUnload(callback: () => void): void {
		this.log.debug('onUnload: Cleaning up intervals.');
		if (this.updateInterval) {
			this.clearTimeout(this.updateInterval);
		}
		if (this.pvService) {
			this.log.debug('onUnload: Stopping PV-Service.');
			this.pvService.destroy();
		}
		callback();
	}
}

if (require.main !== module) {
	module.exports = (options: Partial<utils.AdapterOptions> | undefined) => new OpenMeteoWeather(options);
} else {
	new OpenMeteoWeather();
}
