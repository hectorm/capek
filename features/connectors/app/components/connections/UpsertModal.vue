<script setup lang="ts">
import { useNuxtApp } from "nuxt/app";
import { computed, reactive, useId, useTemplateRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { z } from "zod/v4";

import type { FormSubmitEvent } from "@nuxt/ui";
import UButton from "@nuxt/ui/components/Button.vue";
import UForm from "@nuxt/ui/components/Form.vue";
import UFormField from "@nuxt/ui/components/FormField.vue";
import UInput from "@nuxt/ui/components/Input.vue";
import UModal from "@nuxt/ui/components/Modal.vue";
import USelect from "@nuxt/ui/components/Select.vue";
import UTextarea from "@nuxt/ui/components/Textarea.vue";

import type { ConnectorConfig } from "#layers/connectors/shared/connector";
import type { RouterInputs, RouterOutputs } from "#layers/core/app/types/trpc";
import { getConnectorEditors } from "#layers/connectors/app/utils/editors";
import { ConnectorConfigSchema } from "#layers/connectors/shared/connector";
import { ConnectorsPermissions } from "#layers/connectors/shared/rbac";
import { useFormTest } from "#layers/core/app/composables/form-test";
import { usePermissions } from "#layers/core/app/composables/permissions";
import { useResourceToast } from "#layers/core/app/composables/resource-toast";
import { useUserStore } from "#layers/core/app/stores/user";
import { creatorAccess, fromPrincipalIds, toOwnerIds, toPrincipalIds } from "#layers/core/app/utils/access";

import AccessFields from "#layers/core/app/components/ui/AccessFields.vue";
import ResourceLoadError from "#layers/core/app/components/ui/ResourceLoadError.vue";

type ConnectionReadOutput = RouterOutputs["connectors"]["connection"]["read"];
type ConnectionCreateInput = RouterInputs["connectors"]["connection"]["create"];
type ConnectionUpdateInput = RouterInputs["connectors"]["connection"]["update"];
type ConnectionCreateOrUpdateInput = ConnectionCreateInput | ConnectionUpdateInput;

const props = defineProps<{
  id?: string;
}>();

const emit = defineEmits<{
  close: [{ connection: ConnectionReadOutput | null }];
}>();

const i18n = useI18n();
const { notify } = useResourceToast("connectors.pages.studio.connectors");
const { $trpc } = useNuxtApp();
const { can, canAny } = usePermissions();
const userStore = useUserStore();
const { testing, test } = useFormTest({
  success: i18n.t("connectors.pages.studio.connectors.form.testConnection.success"),
  error: i18n.t("connectors.pages.studio.connectors.form.testConnection.error"),
});
const formId = useId();

const form = useTemplateRef<{ loading: boolean }>("form");

const connectorEditors = getConnectorEditors();

const loaded = await Promise.all([
  props.id ? $trpc.connectors.connection.read.query({ id: props.id }) : Promise.resolve(null),
  props.id ? $trpc.connectors.connection.listAccess.query({ connectionId: props.id }) : Promise.resolve([]),
]).catch(() => null);
let [connection, currentAccess] = loaded ?? [null, []];

if (!props.id && userStore.user) {
  currentAccess = creatorAccess(userStore.user);
}

const canModify = computed(() => {
  if (!props.id) {
    return can(ConnectorsPermissions.ConnectionCreate);
  }
  return canAny(
    [ConnectorsPermissions.ConnectionUpdateAll, ConnectorsPermissions.ConnectionUpdateOwn],
    toOwnerIds(currentAccess),
  );
});

// The selected connector type supplies the validation schema
const schema = z
  .object({
    id: z.uuid().optional(),
    name: z.string().trim().min(1).max(100),
    description: z.string().max(1000).trim().default(""),
    documentation: z.string().max(100000).trim().optional(),
    type: z.string().min(1),
    config: ConnectorConfigSchema,
    editors: z.array(z.string()).default([]),
    users: z.array(z.string()).default([]),
  })
  .superRefine((data, ctx) => {
    const editor = connectorEditors.find((candidate) => candidate.type === data.type);
    if (!editor) {
      ctx.addIssue({
        code: "custom",
        path: ["type"],
        message: i18n.t("connectors.pages.studio.connectors.form.type.unsupported"),
      });
      return;
    }

    const stored = connection?.type === data.type ? connection.config : undefined;
    const parsed = editor.getConfigSchema(stored, i18n.t).safeParse(data.config);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({ code: "custom", path: ["config", ...issue.path], message: issue.message });
      }
    }
  });

type Schema = z.infer<typeof schema>;

const state = reactive<
  Partial<ConnectionCreateOrUpdateInput> & {
    id?: string;
    documentation?: string;
    type: string;
    config: ConnectorConfig;
    editors: string[];
    users: string[];
  }
>({
  id: connection?.id,
  name: connection?.name,
  description: connection?.description,
  documentation: connection?.documentation ?? undefined,
  type: connection?.type ?? connectorEditors[0]?.type ?? "",
  config: structuredClone(connection?.config ?? connectorEditors[0]?.defaults ?? {}),
  ...toPrincipalIds(currentAccess),
});

const typeOptions = connectorEditors.map(({ type, label, icon }) => ({ value: type, label, icon }));

const selectedEditor = computed(() => connectorEditors.find((candidate) => candidate.type === state.type));
const testConfig = computed(() => selectedEditor.value?.getTestConfig(state.config));

const onSubmit = async (event: FormSubmitEvent<Schema>): Promise<void> => {
  try {
    const access = fromPrincipalIds(event.data);
    const documentation = selectedEditor.value?.supportsDocumentation ? event.data.documentation : null;

    if ("id" in event.data && event.data.id) {
      connection = await $trpc.connectors.connection.update.mutate({
        id: event.data.id,
        name: event.data.name,
        description: event.data.description,
        documentation,
        type: event.data.type,
        config: event.data.config,
        access,
      });
    } else {
      connection = await $trpc.connectors.connection.create.mutate({
        name: event.data.name,
        description: event.data.description,
        documentation,
        type: event.data.type,
        config: event.data.config,
        access,
      });
    }

    notify(props.id ? "update" : "create", "success");
    emit("close", { connection });
  } catch {
    notify(props.id ? "update" : "create", "error");
  }
};

const onCancel = (): void => {
  emit("close", { connection: null });
};

const onTestConnection = async (): Promise<void> => {
  if (!testConfig.value) {
    return;
  }

  await test(
    $trpc.connectors.connection.testConnection.mutate({ id: props.id, type: state.type, config: testConfig.value }),
  );
};

watch(
  () => state.type,
  () => {
    state.config = structuredClone(selectedEditor.value?.defaults ?? {});
  },
);
</script>

<template>
  <UModal
    :close="false"
    :dismissible="false"
    :ui="{ footer: 'flex-wrap justify-end' }"
    :title="$t(`connectors.pages.studio.connectors.${props.id ? 'edit' : 'create'}.title`)"
    :description="$t(`connectors.pages.studio.connectors.${props.id ? 'edit' : 'create'}.description`)"
  >
    <template #body>
      <ResourceLoadError v-if="!loaded" @cancel="onCancel" />
      <UForm
        v-else
        :id="formId"
        ref="form"
        :state="state"
        :schema="schema"
        :validate-on="['change']"
        class="w-full max-w-150 space-y-4"
        @submit="onSubmit"
      >
        <UFormField required name="name" :label="$t('connectors.pages.studio.connectors.form.name.label')">
          <UInput
            v-model="state.name"
            type="text"
            class="w-full"
            :disabled="!canModify"
            :placeholder="$t('connectors.pages.studio.connectors.form.name.placeholder')"
          />
        </UFormField>
        <UFormField name="description" :label="$t('connectors.pages.studio.connectors.form.description.label')">
          <UTextarea
            v-model="state.description"
            autoresize
            :maxrows="3"
            class="w-full"
            :disabled="!canModify"
            :placeholder="$t('connectors.pages.studio.connectors.form.description.placeholder')"
          />
        </UFormField>
        <UFormField required name="type" :label="$t('connectors.pages.studio.connectors.form.type.label')">
          <USelect
            v-model="state.type"
            class="w-full"
            :items="typeOptions"
            :icon="selectedEditor?.icon"
            :disabled="typeOptions.length <= 1 || !canModify"
            :placeholder="$t('connectors.pages.studio.connectors.form.type.placeholder')"
          />
        </UFormField>
        <component
          :is="selectedEditor.component"
          v-if="selectedEditor"
          :key="state.type"
          v-model="state.config"
          v-bind="selectedEditor.componentProps"
          :disabled="!canModify"
        />
        <p v-else role="status">{{ $t("connectors.pages.studio.connectors.form.type.unsupported") }}</p>
        <UFormField
          v-if="selectedEditor?.supportsDocumentation"
          name="documentation"
          :label="$t('connectors.pages.studio.connectors.form.documentation.label')"
        >
          <UTextarea
            v-model="state.documentation"
            autoresize
            :minrows="5"
            :maxrows="15"
            class="w-full"
            :disabled="!canModify"
            :placeholder="$t('connectors.pages.studio.connectors.form.documentation.placeholder')"
          />
        </UFormField>
        <AccessFields
          v-model:users="state.users"
          v-model:editors="state.editors"
          :disabled="!canModify"
          :access="currentAccess"
        />
      </UForm>
    </template>
    <template v-if="loaded" #footer>
      <UButton
        type="button"
        class="mr-auto"
        color="neutral"
        variant="outline"
        :loading="testing"
        icon="i-lucide-plug"
        :disabled="!canModify || !testConfig"
        @click="onTestConnection"
      >
        {{
          testing
            ? $t("connectors.pages.studio.connectors.form.testConnection.testing")
            : $t("connectors.pages.studio.connectors.form.testConnection.label")
        }}
      </UButton>
      <UButton type="button" color="neutral" variant="subtle" icon="i-lucide-ban" @click="onCancel">
        {{ $t("connectors.pages.studio.connectors.form.cancel") }}
      </UButton>
      <UButton
        type="submit"
        :form="formId"
        color="primary"
        variant="solid"
        icon="i-lucide-save"
        :loading="form?.loading"
        :disabled="!canModify || !selectedEditor"
      >
        {{ $t(`connectors.pages.studio.connectors.form.${props.id ? "save" : "create"}`) }}
      </UButton>
    </template>
  </UModal>
</template>
