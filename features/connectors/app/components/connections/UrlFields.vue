<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";

import UFormField from "@nuxt/ui/components/FormField.vue";
import UInput from "@nuxt/ui/components/Input.vue";
import USelect from "@nuxt/ui/components/Select.vue";

import { HTTP_REDACTED_VALUE } from "#layers/core/shared/http";

const props = defineProps<{ placeholder: string; authTypes: readonly string[]; disabled: boolean }>();

const config = defineModel<{
  authType?: string;
  connectionString?: string;
  username?: string;
  password?: string;
}>({ required: true });

const i18n = useI18n();

const authTypeOptions = computed(() => {
  return props.authTypes.map((value) => ({
    value,
    label: i18n.t(`connectors.components.connections.urlFields.authType.options.${value}`),
  }));
});
</script>

<template>
  <UFormField
    required
    name="config.connectionString"
    :label="$t('connectors.components.connections.urlFields.connectionString.label')"
  >
    <UInput
      v-model="config.connectionString"
      type="text"
      class="w-full"
      :disabled="disabled"
      :placeholder="placeholder"
    />
  </UFormField>
  <UFormField required name="config.authType" :label="$t('connectors.components.connections.urlFields.authType.label')">
    <USelect
      v-model="config.authType"
      class="w-full"
      :disabled="disabled"
      :items="authTypeOptions"
      :placeholder="$t('connectors.components.connections.urlFields.authType.placeholder')"
    />
  </UFormField>
  <template v-if="config.authType === 'basic'">
    <UFormField name="config.username" :label="$t('connectors.components.connections.urlFields.username.label')">
      <UInput
        v-model="config.username"
        type="text"
        class="w-full"
        :disabled="disabled"
        :placeholder="$t('connectors.components.connections.urlFields.username.placeholder')"
      />
    </UFormField>
    <UFormField name="config.password" :label="$t('connectors.components.connections.urlFields.password.label')">
      <UInput
        v-model="config.password"
        class="w-full"
        type="password"
        :disabled="disabled"
        :placeholder="$t('connectors.components.connections.urlFields.password.placeholder')"
        @input="config.password === HTTP_REDACTED_VALUE && (config.password = '')"
      />
    </UFormField>
  </template>
</template>
