<script setup lang="ts">
import { breakpointsTailwind, provideSSRWidth } from "@vueuse/core";
import { useHeadSafe, useSeoMeta } from "nuxt/app";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import { z } from "zod/v4";

import { NuxtLayout, NuxtLoadingIndicator, NuxtPage, NuxtRouteAnnouncer } from "#components";

import type { ToasterProps } from "@nuxt/ui";
import UApp from "@nuxt/ui/components/App.vue";
import { useLocale } from "@nuxt/ui/composables/useLocale";

import { useDevice } from "#layers/core/app/composables/device";
import { useSettingsStore } from "#layers/core/app/stores/settings";
import { locales } from "#layers/core/app/utils/locales";

const route = useRoute();

const i18n = useI18n();
const settingsStore = useSettingsStore();
const { isMobile } = useDevice();
const { code, dir } = useLocale();

const toaster: ToasterProps = {
  position: "top-right",
  duration: 2000,
};

z.config(locales[i18n.locale.value].zod());

provideSSRWidth(isMobile ? breakpointsTailwind.md : breakpointsTailwind.lg);

useHeadSafe(
  computed(() => ({
    htmlAttrs: { lang: code.value, dir: dir.value },
    meta: [{ charset: "utf-8" }, { name: "viewport", content: "width=device-width, initial-scale=1" }],
    link: [{ rel: "icon", href: "/api/branding/icon" }],
  })),
);

useSeoMeta({
  title: () => {
    const appName = settingsStore.get("branding.name")?.value ?? "";
    return typeof route.meta.title === "string" ? `${i18n.t(route.meta.title)} - ${appName}` : appName;
  },
  description: () => {
    return i18n.t(typeof route.meta.description === "string" ? route.meta.description : "layouts.default.description");
  },
});
</script>

<template>
  <UApp :toaster="toaster">
    <NuxtRouteAnnouncer />
    <NuxtLoadingIndicator color="var(--ui-primary)" />
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </UApp>
</template>
