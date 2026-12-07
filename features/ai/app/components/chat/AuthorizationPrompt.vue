<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";

import type { ButtonProps } from "@nuxt/ui";
import UAlert from "@nuxt/ui/components/Alert.vue";

import type { ChatAuthorizationPart } from "#layers/ai/shared/chat";

const props = defineProps<{
  authorization: ChatAuthorizationPart;
}>();

const i18n = useI18n();

const actions = computed<ButtonProps[]>(() => {
  const query = new URLSearchParams({ scope: props.authorization.scope ?? "" });

  return [
    {
      label: i18n.t("ai.components.chat.authorizationPrompt.connect"),
      icon: "i-lucide-plug",
      color: "primary",
      variant: "solid",
      to: `/api/ai/mcp-servers/${props.authorization.mcpServerId}/authorize?${query.toString()}`,
      external: true,
      target: "_blank",
      rel: "noopener",
    },
  ];
});
</script>

<template>
  <UAlert
    color="neutral"
    variant="outline"
    :actions="actions"
    orientation="horizontal"
    icon="i-lucide-key-round"
    :description="$t('ai.components.chat.authorizationPrompt.description')"
    :title="$t('ai.components.chat.authorizationPrompt.title', { name: authorization.name })"
  />
</template>
