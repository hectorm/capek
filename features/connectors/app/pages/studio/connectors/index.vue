<script setup lang="ts">
import { useNuxtApp } from "nuxt/app";

import UBadge from "@nuxt/ui/components/Badge.vue";
import { useOverlay } from "@nuxt/ui/composables/useOverlay";

import type { ResourceTableColumn } from "#layers/core/app/composables/resource-table";
import type { RouterInputs, RouterOutputs } from "#layers/core/app/types/trpc";
import { getConnectorEditors } from "#layers/connectors/app/utils/editors";
import { ConnectorsPermissions } from "#layers/connectors/shared/rbac";
import { usePermissions } from "#layers/core/app/composables/permissions";
import { useResourceTable } from "#layers/core/app/composables/resource-table";
import { definePageMeta } from "#layers/core/app/utils/page-meta";
import { MAX_PAGE_SIZE } from "#layers/core/shared/pagination";

import LazyUpsertModal from "#layers/connectors/app/components/connections/UpsertModal.vue";
import ConfirmDeleteModal from "#layers/core/app/components/ui/ConfirmDeleteModal.vue";
import ResourceTable from "#layers/core/app/components/ui/ResourceTable.vue";

type SearchInput = NonNullable<Exclude<RouterInputs["connectors"]["connection"]["search"], void>>;
type SearchOutput = RouterOutputs["connectors"]["connection"]["search"];

type Connection = SearchOutput["connections"][number];

const overlay = useOverlay();
const { $trpc } = useNuxtApp();
const { can, canAny } = usePermissions();

const connectorEditors = getConnectorEditors();

const getTypeLabel = (type: string): string => {
  return connectorEditors.find((editor) => editor.type === type)?.label ?? type;
};

const getTypeIcon = (type: string): string | undefined => {
  return connectorEditors.find((editor) => editor.type === type)?.icon;
};

const table = await useResourceTable({
  key: "connectors.connection.search",
  query: { limit: MAX_PAGE_SIZE, orderBy: "name", order: "asc" },
  search: async (input: SearchInput) => {
    const result = await $trpc.connectors.connection.search.query(input);
    return { rows: result.connections, nextCursor: result.nextCursor };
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
    filterable: true,
    class: { th: "w-0 min-w-75", td: "w-0 max-w-150 truncate" },
  },
  {
    id: "type",
    sortable: true,
    filterable: true,
    items: connectorEditors.map((editor) => editor.type),
    labelFn: getTypeLabel,
    iconFn: getTypeIcon,
    class: { th: "w-0 min-w-25", td: "w-0" },
  },
];

const deletePermissions = [ConnectorsPermissions.ConnectionDeleteAll, ConnectorsPermissions.ConnectionDeleteOwn];

// A row that the user can only list has no form to open
const canUpdate = (connection: Connection): boolean => {
  return connection.canRead;
};

const canDelete = (): boolean => {
  return canAny(deletePermissions);
};

const handleUpsertModal = async (id?: string): Promise<void> => {
  const instance = overlay.create(LazyUpsertModal, { destroyOnClose: true }).open({ id });
  const modalResult = (await instance.result) as { connection: Connection | null };
  if (modalResult.connection) {
    await table.refresh();
  }
};

const handleDeleteModal = async (connection: Connection): Promise<void> => {
  const instance = overlay.create(ConfirmDeleteModal, { destroyOnClose: true }).open({
    i18nPrefix: "connectors.pages.studio.connectors",
    name: connection.name,
    deletePermissions,
    loadAccess: () => $trpc.connectors.connection.listAccess.query({ connectionId: connection.id }),
    remove: () => $trpc.connectors.connection.delete.mutate({ id: connection.id }),
  });
  const { deleted } = (await instance.result) as { deleted: boolean };
  if (deleted) {
    await table.refresh();
  }
};

definePageMeta({
  title: "connectors.pages.studio.connectors.title",
  description: "connectors.pages.studio.connectors.description",
  permissions: [
    ConnectorsPermissions.ConnectionCreate,
    ConnectorsPermissions.ConnectionUpdateAll,
    ConnectorsPermissions.ConnectionUpdateOwn,
  ],
});
</script>

<template>
  <ResourceTable
    :table="table"
    :columns="columns"
    :can-delete="canDelete"
    :can-update="canUpdate"
    i18n-prefix="connectors.pages.studio.connectors"
    :can-create="can(ConnectorsPermissions.ConnectionCreate)"
    @create="() => void handleUpsertModal()"
    @delete="(row) => void handleDeleteModal(row)"
    @update="(row) => void handleUpsertModal(row.id)"
  >
    <template #type-cell="{ row }">
      <UBadge color="neutral" variant="outline" :icon="getTypeIcon(row.type)" :label="getTypeLabel(row.type)" />
    </template>
  </ResourceTable>
</template>
