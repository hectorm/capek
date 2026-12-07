<script setup lang="ts">
import { useNuxtApp } from "nuxt/app";
import { computed, reactive } from "vue";
import { useI18n } from "vue-i18n";
import { z } from "zod/v4";

import type { AccordionItem, FormSubmitEvent } from "@nuxt/ui";
import UAccordion from "@nuxt/ui/components/Accordion.vue";
import UBadge from "@nuxt/ui/components/Badge.vue";
import UButton from "@nuxt/ui/components/Button.vue";
import UFieldGroup from "@nuxt/ui/components/FieldGroup.vue";
import UForm from "@nuxt/ui/components/Form.vue";
import UFormField from "@nuxt/ui/components/FormField.vue";
import UIcon from "@nuxt/ui/components/Icon.vue";
import UInput from "@nuxt/ui/components/Input.vue";
import UModal from "@nuxt/ui/components/Modal.vue";
import URadioGroup from "@nuxt/ui/components/RadioGroup.vue";
import USwitch from "@nuxt/ui/components/Switch.vue";
import UTextarea from "@nuxt/ui/components/Textarea.vue";

import type { RouterInputs, RouterOutputs } from "#layers/core/app/types/trpc";
import type { HttpHeader } from "#layers/core/shared/http";
import {
  hasOAuthClientIssuer,
  MCPServerOAuthIssuerSchema,
  MCPServerParameters,
  MCPServerParametersSchema,
} from "#layers/ai/shared/mcp";
import { AiPermissions } from "#layers/ai/shared/rbac";
import { useFormTest } from "#layers/core/app/composables/form-test";
import { usePermissions } from "#layers/core/app/composables/permissions";
import { useResourceToast } from "#layers/core/app/composables/resource-toast";
import { useUserStore } from "#layers/core/app/stores/user";
import { creatorAccess, fromPrincipalIds, toOwnerIds, toPrincipalIds } from "#layers/core/app/utils/access";
import { HTTP_REDACTED_VALUE, HttpHeadersSchema, HttpUrlSchema } from "#layers/core/shared/http";

import AccessFields from "#layers/core/app/components/ui/AccessFields.vue";
import NumberParameterField from "#layers/core/app/components/ui/NumberParameterField.vue";
import ResourceLoadError from "#layers/core/app/components/ui/ResourceLoadError.vue";

type McpServerReadOutput = RouterOutputs["ai"]["mcpServer"]["read"];
type McpServerCreateInput = RouterInputs["ai"]["mcpServer"]["create"];
type McpServerUpdateInput = RouterInputs["ai"]["mcpServer"]["update"];
type McpServerCreateOrUpdateInput = McpServerCreateInput | McpServerUpdateInput;

const props = defineProps<{
  id?: string;
}>();

const emit = defineEmits<{
  close: [{ mcpServer: McpServerReadOutput | null }];
}>();

const i18n = useI18n();
const { notify } = useResourceToast("ai.pages.studio.mcpServers");
const { $trpc } = useNuxtApp();
const { can, canAny } = usePermissions();
const userStore = useUserStore();
const { testing, test } = useFormTest({
  success: i18n.t("ai.pages.studio.mcpServers.form.testConnection.success"),
  error: i18n.t("ai.pages.studio.mcpServers.form.testConnection.error"),
});

const loaded = await Promise.all([
  props.id ? $trpc.ai.mcpServer.read.query({ id: props.id }) : Promise.resolve(null),
  props.id ? $trpc.ai.mcpServer.listAccess.query({ mcpServerId: props.id }) : Promise.resolve([]),
  $trpc.ai.mcpServer.readRedirectUri.query(),
]).catch(() => null);
let [mcpServer, currentAccess] = loaded ?? [null, []];
const redirectUri = loaded?.[2];

if (!props.id && userStore.user) {
  currentAccess = creatorAccess(userStore.user);
}

const canModify = computed(() => {
  if (!props.id) {
    return can(AiPermissions.McpServerCreate);
  }
  return canAny([AiPermissions.McpServerUpdateAll, AiPermissions.McpServerUpdateOwn], toOwnerIds(currentAccess));
});

const MCPServerFormSchema = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1).max(100),
  description: z.string().max(1000).trim().default(""),
  url: HttpUrlSchema,
  headers: HttpHeadersSchema.default([]),
  stateful: z.boolean().default(false),
  editors: z.array(z.string()).default([]),
  users: z.array(z.string()).default([]),
  ...MCPServerParametersSchema.shape,
});

const schema = z
  .discriminatedUnion("authType", [
    MCPServerFormSchema.extend({ authType: z.literal("headers") }),
    MCPServerFormSchema.extend({
      authType: z.literal("oauth"),
      oauthClientId: z.string().max(1000).trim().default(""),
      oauthClientSecret: z.string().max(1000).trim().default(""),
      oauthIssuer: MCPServerOAuthIssuerSchema.default(""),
      oauthResourceIndicator: z.boolean().default(true),
    }).refine(hasOAuthClientIssuer, {
      path: ["oauthIssuer"],
      message: i18n.t("ai.pages.studio.mcpServers.form.oauthIssuer.required"),
    }),
  ])
  .superRefine((data, ctx) => {
    if (!mcpServer) {
      return;
    }

    const message = i18n.t("errors.secretRequired");
    const urlChanged = data.url !== mcpServer.url;
    if (urlChanged && data.headers.some((header) => header.value === HTTP_REDACTED_VALUE)) {
      ctx.addIssue({ code: "custom", path: ["headers"], message });
    }
    if (
      data.authType === "oauth" &&
      (urlChanged || data.oauthIssuer !== mcpServer.oauthIssuer || data.oauthClientId !== mcpServer.oauthClientId) &&
      data.oauthClientSecret === HTTP_REDACTED_VALUE
    ) {
      ctx.addIssue({ code: "custom", path: ["oauthClientSecret"], message });
    }
  });

type Schema = z.infer<typeof schema>;

const state = reactive<
  Partial<McpServerCreateOrUpdateInput> & {
    id?: string;
    headers: HttpHeader[];
    oauthResourceIndicator: boolean;
    stateful: boolean;
    editors: string[];
    users: string[];
  }
>({
  id: mcpServer?.id,
  name: mcpServer?.name,
  description: mcpServer?.description,
  url: mcpServer?.url,
  headers: mcpServer?.headers ?? [],
  authType: mcpServer?.authType ?? "headers",
  oauthClientId: mcpServer?.oauthClientId,
  oauthClientSecret: mcpServer?.oauthClientSecret,
  oauthIssuer: mcpServer?.oauthIssuer,
  oauthResourceIndicator: mcpServer?.oauthResourceIndicator ?? true,
  stateful: mcpServer?.stateful ?? false,
  toolCallTimeoutSec: mcpServer?.toolCallTimeoutSec,
  ...toPrincipalIds(currentAccess),
});

const authTypeOptions = [
  { value: "headers", label: i18n.t("ai.pages.studio.mcpServers.form.authType.headers") },
  { value: "oauth", label: i18n.t("ai.pages.studio.mcpServers.form.authType.oauth") },
];

const advancedSettingsEntries = Object.entries(MCPServerParameters) as [
  keyof typeof MCPServerParameters,
  (typeof MCPServerParameters)[keyof typeof MCPServerParameters],
][];

const advancedSettingsItems = computed<AccordionItem[]>(() => [
  {
    label: i18n.t("ai.pages.studio.mcpServers.form.advancedSettings.label"),
    slot: "advanced" as const,
  },
]);

const advancedSettingsCount = computed(() => advancedSettingsEntries.filter(([key]) => state[key] != null).length);

const onAddHeader = (): void => {
  state.headers.push({ name: "", value: "" });
};

const onRemoveHeader = (index: number): void => {
  state.headers.splice(index, 1);
};

const onSubmit = async (event: FormSubmitEvent<Schema>): Promise<void> => {
  try {
    const { id, editors, users, ...settings } = event.data;
    const data = { ...settings, access: fromPrincipalIds({ editors, users }) };
    mcpServer = id
      ? await $trpc.ai.mcpServer.update.mutate({ ...data, id })
      : await $trpc.ai.mcpServer.create.mutate(data);
    state.id = mcpServer.id;

    notify(props.id ? "update" : "create", "success");
    emit("close", { mcpServer });
  } catch {
    notify(props.id ? "update" : "create", "error");
  }
};

const onCancel = (): void => {
  emit("close", { mcpServer: null });
};

const onTestConnection = async (): Promise<void> => {
  if (!state.url) {
    return;
  }

  const client = state.authType === "oauth" ? state : undefined;
  await test(
    $trpc.ai.mcpServer.testConnection.mutate({
      id: props.id,
      url: state.url,
      headers: state.headers,
      authType: state.authType,
      oauthClientId: client?.oauthClientId,
      oauthIssuer: client?.oauthIssuer,
    }),
  );
};
</script>

<template>
  <UModal
    :close="false"
    :dismissible="false"
    :title="$t(`ai.pages.studio.mcpServers.${props.id ? 'edit' : 'create'}.title`)"
    :description="$t(`ai.pages.studio.mcpServers.${props.id ? 'edit' : 'create'}.description`)"
  >
    <template #body>
      <ResourceLoadError v-if="!loaded" @cancel="onCancel" />
      <UForm
        v-else
        :state="state"
        :schema="schema"
        :validate-on="['change']"
        class="w-full max-w-150 space-y-4"
        @submit="onSubmit"
      >
        <UFormField required name="name" :label="$t('ai.pages.studio.mcpServers.form.name.label')">
          <UInput
            v-model="state.name"
            type="text"
            class="w-full"
            :disabled="!canModify"
            :placeholder="$t('ai.pages.studio.mcpServers.form.name.placeholder')"
          />
        </UFormField>
        <UFormField name="description" :label="$t('ai.pages.studio.mcpServers.form.description.label')">
          <UTextarea
            v-model="state.description"
            autoresize
            :maxrows="3"
            class="w-full"
            :disabled="!canModify"
            :placeholder="$t('ai.pages.studio.mcpServers.form.description.placeholder')"
          />
        </UFormField>
        <UFormField required name="url" :label="$t('ai.pages.studio.mcpServers.form.url.label')">
          <UInput
            v-model="state.url"
            type="url"
            class="w-full"
            :disabled="!canModify"
            :placeholder="$t('ai.pages.studio.mcpServers.form.url.placeholder')"
          />
        </UFormField>
        <UFormField required name="authType" :label="$t('ai.pages.studio.mcpServers.form.authType.label')">
          <URadioGroup
            v-model="state.authType"
            variant="table"
            :disabled="!canModify"
            :items="authTypeOptions"
            orientation="horizontal"
            :ui="{ item: 'px-2.5 py-1.25' }"
          />
        </UFormField>
        <template v-if="state.authType === 'oauth'">
          <UFormField
            name="oauthClientId"
            :label="$t('ai.pages.studio.mcpServers.form.oauthClientId.label')"
            :description="$t('ai.pages.studio.mcpServers.form.oauthClientId.hint', { redirectUri })"
          >
            <UInput
              v-model="state.oauthClientId"
              type="text"
              class="w-full"
              autocomplete="off"
              :disabled="!canModify"
              :placeholder="$t('ai.pages.studio.mcpServers.form.oauthClientId.placeholder')"
            />
          </UFormField>
          <UFormField name="oauthClientSecret" :label="$t('ai.pages.studio.mcpServers.form.oauthClientSecret.label')">
            <UInput
              v-model="state.oauthClientSecret"
              class="w-full"
              type="password"
              autocomplete="off"
              :disabled="!canModify"
              :placeholder="$t('ai.pages.studio.mcpServers.form.oauthClientSecret.placeholder')"
              @input="state.oauthClientSecret === HTTP_REDACTED_VALUE && (state.oauthClientSecret = '')"
            />
          </UFormField>
          <UFormField name="oauthIssuer" :label="$t('ai.pages.studio.mcpServers.form.oauthIssuer.label')">
            <UInput
              v-model="state.oauthIssuer"
              type="url"
              class="w-full"
              :disabled="!canModify"
              :placeholder="$t('ai.pages.studio.mcpServers.form.oauthIssuer.placeholder')"
            />
          </UFormField>
          <UFormField
            name="oauthResourceIndicator"
            :label="$t('ai.pages.studio.mcpServers.form.oauthResourceIndicator.label')"
          >
            <USwitch
              v-model="state.oauthResourceIndicator"
              :disabled="!canModify"
              :description="$t('ai.pages.studio.mcpServers.form.oauthResourceIndicator.description')"
            />
          </UFormField>
        </template>
        <UFormField name="headers" :label="$t('ai.pages.studio.mcpServers.form.headers.label')">
          <div class="flex flex-col gap-2">
            <UFieldGroup v-for="(header, index) in state.headers" :key="index">
              <UInput
                v-model="header.name"
                required
                type="text"
                class="w-1/3"
                color="neutral"
                variant="outline"
                autocomplete="off"
                :disabled="!canModify"
                pattern="[a-zA-Z0-9!#$%&'*+\-.^_`\|~]+"
                :placeholder="$t('ai.pages.studio.mcpServers.form.headers.namePlaceholder')"
                @input="header.value === HTTP_REDACTED_VALUE && (header.value = '')"
              />
              <UInput
                v-model="header.value"
                required
                class="flex-1"
                color="neutral"
                type="password"
                variant="outline"
                autocomplete="off"
                :disabled="!canModify"
                :placeholder="$t('ai.pages.studio.mcpServers.form.headers.valuePlaceholder')"
                @input="header.value === HTTP_REDACTED_VALUE && (header.value = '')"
              />
              <UButton
                v-if="canModify"
                color="neutral"
                variant="outline"
                icon="i-lucide-trash-2"
                :aria-label="$t('ai.pages.studio.mcpServers.form.headers.remove')"
                @click="onRemoveHeader(index)"
              />
            </UFieldGroup>
            <UFieldGroup>
              <UButton
                class="flex-1"
                color="neutral"
                variant="outline"
                icon="i-lucide-plus"
                :disabled="!canModify"
                :label="$t('ai.pages.studio.mcpServers.form.headers.add')"
                @click="onAddHeader"
              />
            </UFieldGroup>
          </div>
        </UFormField>
        <UFormField name="stateful" :label="$t('ai.pages.studio.mcpServers.form.stateful.label')">
          <USwitch
            v-model="state.stateful"
            :disabled="!canModify"
            :description="$t('ai.pages.studio.mcpServers.form.stateful.description')"
          />
        </UFormField>
        <AccessFields
          v-model:users="state.users"
          v-model:editors="state.editors"
          :disabled="!canModify"
          :access="currentAccess"
        />
        <UAccordion :ui="{ trigger: 'pt-0' }" :items="advancedSettingsItems">
          <template #leading>
            <UIcon class="size-5" name="i-lucide-settings-2" />
          </template>
          <template #trailing="{ open }">
            <UBadge v-if="advancedSettingsCount > 0" size="sm" color="primary" variant="subtle">
              {{ $t("ai.pages.studio.mcpServers.form.advancedSettings.customized", { count: advancedSettingsCount }) }}
            </UBadge>
            <div class="flex flex-1 justify-end">
              <UIcon class="size-5 text-muted" :name="open ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" />
            </div>
          </template>
          <template #advanced>
            <div class="space-y-4 pb-4">
              <UFormField
                v-for="[key, params] in advancedSettingsEntries"
                :key="key"
                :name="key"
                :label="$t(`ai.pages.studio.mcpServers.form.${key}.label`)"
                :description="$t(`ai.pages.studio.mcpServers.form.${key}.hint`)"
              >
                <NumberParameterField
                  :max="params.max"
                  :min="params.min"
                  :step="params.step"
                  :disabled="!canModify"
                  :default="params.default"
                  :model-value="state[key]"
                  :default-hint="
                    $t('ai.pages.studio.mcpServers.form.advancedSettings.default', { value: params.default })
                  "
                  @update:model-value="(v) => (state[key] = v)"
                />
              </UFormField>
            </div>
          </template>
        </UAccordion>
        <div class="flex justify-end gap-2">
          <UButton
            type="button"
            class="mr-auto"
            color="neutral"
            variant="outline"
            :loading="testing"
            icon="i-lucide-plug"
            :disabled="!canModify || !state.url"
            @click="onTestConnection"
          >
            {{
              testing
                ? $t("ai.pages.studio.mcpServers.form.testConnection.testing")
                : $t("ai.pages.studio.mcpServers.form.testConnection.label")
            }}
          </UButton>
          <UButton type="button" color="neutral" variant="subtle" icon="i-lucide-ban" @click="onCancel">
            {{ $t("ai.pages.studio.mcpServers.form.cancel") }}
          </UButton>
          <UButton
            loading-auto
            type="submit"
            color="primary"
            variant="solid"
            icon="i-lucide-save"
            :disabled="!canModify"
          >
            {{ $t(`ai.pages.studio.mcpServers.form.${props.id ? "save" : "create"}`) }}
          </UButton>
        </div>
      </UForm>
    </template>
  </UModal>
</template>
