import type { Locale } from "vue-i18n";
import * as zodLocales from "zod/v4/locales";

export const locales = {
  en: { zod: zodLocales.en },
  es: { zod: zodLocales.es },
} satisfies Record<Locale, { zod: typeof zodLocales.en }>;
