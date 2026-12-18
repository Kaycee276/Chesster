import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import LanguageDetector from "i18next-browser-languagedetector";

import en from "./locales/en.json";
import es from "./locales/es.json";
import fr from "./locales/fr.json";
import zh from "./locales/zh.json";
import ar from "./locales/ar.json";

const resources = {
	en: { translation: en },
	es: { translation: es },
	fr: { translation: fr },
	zh: { translation: zh },
	ar: { translation: ar },
};

const detectorOptions = {
	order: ["localStorage", "navigator", "htmlTag", "path", "subdomain"],
	lookupLocalStorage: "i18nextLng",
	caches: ["localStorage"],
	checkWhitelist: true,
};

i18n
	.use(LanguageDetector)
	.use(initReactI18next)
	.init({
		resources,
		supportedLngs: ["en", "es", "fr", "zh", "ar"],
		nonExplicitSupportedLngs: true,
		fallbackLng: "en",
		defaultNS: "translation",
		ns: ["translation"],
		interpolation: {
			escapeValue: false,
		},
		detection: detectorOptions,
		react: {
			useSuspense: false,
		},
		returnEmptyString: false,
	});

const RTL_LANGUAGES = new Set(["ar"]);

export function syncDocumentDirection(lng?: string): void {
	if (typeof document === "undefined") return;
	const rawLng = lng || i18n.resolvedLanguage || i18n.language || "en";
	const baseLang = rawLng.split("-")[0].toLowerCase();
	document.documentElement.dir = RTL_LANGUAGES.has(baseLang) ? "rtl" : "ltr";
	document.documentElement.lang = baseLang;
}

syncDocumentDirection();
i18n.on("languageChanged", syncDocumentDirection);

export default i18n;
