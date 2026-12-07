<script setup lang="ts">
import { useNuxtApp } from "nuxt/app";

import { useOverlay } from "@nuxt/ui/composables/useOverlay";

import type { ResourceTableColumn } from "#layers/core/app/composables/resource-table";
import type { RouterInputs, RouterOutputs } from "#layers/core/app/types/trpc";
import { AiPermissions } from "#layers/ai/shared/rbac";
import { usePermissions } from "#layers/core/app/composables/permissions";
import { useResourceTable } from "#layers/core/app/composables/resource-table";
import { definePageMeta } from "#layers/core/app/utils/page-meta";
import { MAX_PAGE_SIZE } from "#layers/core/shared/pagination";

import ConfirmDeleteModal from "#layers/core/app/components/ui/ConfirmDeleteModal.vue";
import ResourceTable from "#layers/core/app/components/ui/ResourceTable.vue";

type SearchInput = NonNullable<Exclude<RouterInputs["ai"]["mcpServerToken"]["search"], void>>;
type SearchOutput = RouterOutputs["ai"]["mcpServerToken"]["search"];

type McpServerToken = SearchOutput["mcpServerTokens"][number];

const overlay = useOverlay();
const { $trpc } = useNuxtApp();
const { canAny } = usePermissions();

const table = await useResourceTable({
  key: "ai.mcpServerToken.search",
  query: { limit: MAX_PAGE_SIZE, orderBy: "name", order: "asc" },
  search: async (input: SearchInput) => {
    const result = await $trpc.ai.mcpServerToken.search.query(input);
    return { rows: result.mcpServerTokens, nextCursor: result.nextCursor };
  },
});

const columns: ResourceTableColumn<SearchInput>[] = [
  {
    id: "name",
    sortable: true,
    filterable: true,
    class: { th: "w-0 min-w-50", td: "w-0 max-w-125 truncate" },
  },
  {
    id: "description",
    sortable: true,
    filterable: true,
    class: { th: "w-0 min-w-75", td: "w-0 max-w-150 truncate" },
  },
];

const deletePermissions = [AiPermissions.McpServerUseAll, AiPermissions.McpServerUseOwn];

// Connections are only deleted
const canUpdate = (): boolean => {
  return false;
};

const canDelete = (): boolean => {
  return canAny(deletePermissions);
};

const handleDeleteModal = async (mcpServerToken: McpServerToken): Promise<void> => {
  const instance = overlay.create(ConfirmDeleteModal, { destroyOnClose: true }).open({
    i18nPrefix: "ai.pages.settings.connections",
    name: mcpServerToken.name,
    deletePermissions,
    isOwner: true,
    requireName: false,
    remove: () => $trpc.ai.mcpServerToken.delete.mutate({ mcpServerId: mcpServerToken.id }),
  });
  const { deleted } = (await instance.result) as { deleted: boolean };
  if (deleted) {
    await table.refresh();
  }
};

definePageMeta({
  title: "ai.pages.settings.connections.title",
  description: "ai.pages.settings.connections.description",
  permissions: [AiPermissions.McpServerUseAll, AiPermissions.McpServerUseOwn],
});
</script>

<template>
  <ResourceTable
    :table="table"
    :columns="columns"
    :can-delete="canDelete"
    :can-update="canUpdate"
    i18n-prefix="ai.pages.settings.connections"
    @delete="(row) => void handleDeleteModal(row)"
  />
</template>
