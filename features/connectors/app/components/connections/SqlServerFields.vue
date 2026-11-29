<script setup lang="ts">
import UFormField from "@nuxt/ui/components/FormField.vue";
import UInput from "@nuxt/ui/components/Input.vue";

import { HTTP_REDACTED_VALUE } from "#layers/core/shared/http";

import UrlFields from "#layers/connectors/app/components/connections/UrlFields.vue";

const props = defineProps<{ placeholder: string; authTypes: readonly string[]; disabled: boolean }>();

const config = defineModel<{
  authType?: string;
  azureTenantId?: string;
  azureClientId?: string;
  azureClientSecret?: string;
}>({ required: true });
</script>

<template>
  <UrlFields v-bind="props" v-model="config" />
  <UFormField
    v-if="config.authType === 'azure-service-principal'"
    name="config.azureTenantId"
    :label="$t('connectors.components.connections.sqlServerFields.azureTenantId.label')"
  >
    <UInput
      v-model="config.azureTenantId"
      type="text"
      class="w-full"
      :disabled="disabled"
      :placeholder="$t('connectors.components.connections.sqlServerFields.azureTenantId.placeholder')"
    />
  </UFormField>
  <UFormField
    v-if="config.authType === 'azure-service-principal' || config.authType === 'azure-managed-identity'"
    name="config.azureClientId"
    :label="$t('connectors.components.connections.sqlServerFields.azureClientId.label')"
  >
    <UInput
      v-model="config.azureClientId"
      type="text"
      class="w-full"
      :disabled="disabled"
      :placeholder="$t('connectors.components.connections.sqlServerFields.azureClientId.placeholder')"
    />
  </UFormField>
  <UFormField
    v-if="config.authType === 'azure-service-principal'"
    name="config.azureClientSecret"
    :label="$t('connectors.components.connections.sqlServerFields.azureClientSecret.label')"
  >
    <UInput
      v-model="config.azureClientSecret"
      class="w-full"
      type="password"
      :disabled="disabled"
      :placeholder="$t('connectors.components.connections.sqlServerFields.azureClientSecret.placeholder')"
      @input="config.azureClientSecret === HTTP_REDACTED_VALUE && (config.azureClientSecret = '')"
    />
  </UFormField>
</template>
