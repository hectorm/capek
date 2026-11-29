import { useNuxtApp } from "nuxt/app";
import { useI18n } from "vue-i18n";

import type { Principal } from "#layers/core/shared/rbac";
import { usePermissions } from "#layers/core/app/composables/permissions";
import { EVERYONE_PRINCIPAL_ID } from "#layers/core/app/utils/access";
import { SEARCH_SUGGESTION_LIMIT } from "#layers/core/shared/pagination";
import { CorePermissions } from "#layers/core/shared/rbac";

export interface PrincipalSearch {
  // The users field offers everyone to who can share with everyone
  search: (query?: string, options?: { everyone?: boolean }) => Promise<string[]>;
  getLabel: (id: string) => string;
  getIcon: (id: string) => string | undefined;
  preload: (accessList: Principal[]) => void;
  // Sharing with everyone takes the permission to list every user
  canShareWithEveryone: boolean;
}

export const usePrincipalSearch = (): PrincipalSearch => {
  const { $trpc } = useNuxtApp();
  const i18n = useI18n();
  const { canAny } = usePermissions();
  const cache = new Map<string, { label: string; icon: string }>();
  const canShareWithEveryone = canAny([CorePermissions.UserListAll]);

  // The label follows the language of the user while a dialog stays open
  const getEveryoneLabel = (): string => {
    return i18n.t("components.accessFields.everyone");
  };

  const search = async (query?: string, options: { everyone?: boolean } = {}): Promise<string[]> => {
    const [groups, users] = await Promise.all([
      canAny([CorePermissions.GroupListAll, CorePermissions.GroupListOwn])
        ? $trpc.group.search.query({ search: query, limit: SEARCH_SUGGESTION_LIMIT })
        : { groups: [] },
      canAny([CorePermissions.UserListAll])
        ? $trpc.user.search.query({ search: query, limit: SEARCH_SUGGESTION_LIMIT })
        : { users: [] },
    ]);

    groups.groups.forEach((group) => {
      cache.set(`group:${group.id}`, { label: group.name, icon: "i-lucide-users" });
    });
    users.users.forEach((user) => {
      cache.set(`user:${user.id}`, { label: `${user.username} (${user.email})`, icon: "i-lucide-user" });
    });

    const matchesEveryone = getEveryoneLabel()
      .toLowerCase()
      .includes(query?.trim().toLowerCase() ?? "");

    return [
      ...(options.everyone && canShareWithEveryone && matchesEveryone ? [EVERYONE_PRINCIPAL_ID] : []),
      ...groups.groups.map((g) => `group:${g.id}`),
      ...users.users.map((u) => `user:${u.id}`),
    ];
  };

  const getLabel = (id: string): string => {
    return id === EVERYONE_PRINCIPAL_ID ? getEveryoneLabel() : (cache.get(id)?.label ?? id);
  };

  const getIcon = (id: string): string | undefined => {
    return id === EVERYONE_PRINCIPAL_ID ? "i-lucide-globe" : cache.get(id)?.icon;
  };

  const preload = (accessList: Principal[]): void => {
    accessList.forEach((item) => {
      if (item.type === "group") {
        cache.set(`group:${item.id}`, { label: item.groupname, icon: "i-lucide-users" });
      } else if (item.type === "user") {
        cache.set(`user:${item.id}`, { label: `${item.username} (${item.email})`, icon: "i-lucide-user" });
      }
    });
  };

  return {
    search,
    getLabel,
    getIcon,
    preload,
    canShareWithEveryone,
  };
};
