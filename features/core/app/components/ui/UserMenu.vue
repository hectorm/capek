<script setup lang="ts">
import { useNuxtApp } from "nuxt/app";
import { storeToRefs } from "pinia";
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { z } from "zod/v4";

import type { DropdownMenuItem } from "@nuxt/ui";
import UButton from "@nuxt/ui/components/Button.vue";
import UDropdownMenu from "@nuxt/ui/components/DropdownMenu.vue";

import { useAppFeatures } from "#layers/core/app/composables/features";
import { useUserStore } from "#layers/core/app/stores/user";
import { keepMovedFocus } from "#layers/core/app/utils/focus";
import { locales } from "#layers/core/app/utils/locales";

defineProps<{
  collapsed?: boolean;
}>();

const { $colorMode: colorMode } = useNuxtApp();
const i18n = useI18n();

const userStore = useUserStore();
const { user } = storeToRefs(userStore);

const { userMenu } = useAppFeatures();

const picture = ref<string>();

const items = computed<DropdownMenuItem[]>(() => {
  const menuItems: DropdownMenuItem[] = [];

  if (user.value) {
    menuItems.push({ type: "label", label: user.value.fullname }, { type: "separator" });
  }

  for (const item of userMenu.value) {
    menuItems.push({
      type: "link",
      label: i18n.t(item.label),
      icon: item.icon,
      to: item.to,
    });
  }

  menuItems.push({
    type: "link",
    label: i18n.t("components.userMenu.language.label"),
    icon: "i-lucide-globe",
    children: i18n.locales.value.map((locale) => ({
      type: "checkbox",
      label: locale.name ?? "",
      checked: i18n.locale.value === locale.code,
      onSelect(event: Event) {
        event.preventDefault();
        void i18n.setLocale(locale.code);
        z.config(locales[locale.code].zod());
      },
    })),
  });

  menuItems.push({
    type: "link",
    label: i18n.t("components.userMenu.theme.label"),
    icon: "i-lucide-sun-moon",
    children: ["light", "dark", "system"].map((theme) => ({
      type: "checkbox",
      label: i18n.t(`components.userMenu.theme.value.${theme}`),
      icon: theme === "light" ? "i-lucide-sun" : theme === "dark" ? "i-lucide-moon" : "i-lucide-monitor",
      checked: colorMode.preference === theme,
      onSelect(event: Event) {
        event.preventDefault();
        colorMode.preference = theme;
      },
    })),
  });

  if (user.value?.canLogOut) {
    menuItems.push(
      { type: "separator" },
      {
        type: "link",
        label: i18n.t("components.userMenu.logOut.label"),
        icon: "i-lucide-log-out",
        to: "/api/logout",
        external: true,
      },
    );
  } else if (!user.value) {
    menuItems.push(
      { type: "separator" },
      {
        type: "link",
        label: i18n.t("components.userMenu.logIn.label"),
        icon: "i-lucide-log-in",
        to: "/api/login",
        external: true,
      },
    );
  }

  return menuItems;
});

onMounted(() => {
  const source = user.value?.picture;
  if (source) {
    const image = new Image();
    image.onload = () => {
      picture.value = source;
    };
    image.src = source;
  }
});
</script>

<template>
  <UDropdownMenu
    :items="items"
    :ui="{ content: collapsed ? 'w-48' : 'w-(--reka-dropdown-menu-trigger-width)' }"
    :content="{ align: 'center', collisionPadding: 12, onCloseAutoFocus: keepMovedFocus }"
  >
    <UButton
      color="neutral"
      variant="ghost"
      :block="!collapsed"
      :square="collapsed"
      class="data-[state=open]:bg-elevated"
      :ui="{ trailingIcon: 'text-dimmed' }"
      :icon="user ? undefined : 'i-lucide-circle-user'"
      :trailing-icon="collapsed ? undefined : 'i-lucide-chevrons-up-down'"
      :aria-label="user?.fullname ?? i18n.t('components.userMenu.anonymous.label')"
      :avatar="user ? { src: picture, alt: user.fullname, size: '2xs' } : undefined"
      :label="collapsed ? undefined : (user?.fullname ?? i18n.t('components.userMenu.anonymous.label'))"
    />
    <template #chip-leading="{ item }">
      <span
        class="ms-0.5 size-2 rounded-full bg-(--chip)"
        :style="{ '--chip': `var(--color-${(item as { chip?: string }).chip}-400)` }"
      />
    </template>
  </UDropdownMenu>
</template>
