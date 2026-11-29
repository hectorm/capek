import type { RoleName } from "#layers/core/shared/rbac";
import { Roles } from "#layers/core/shared/rbac";

export const ConnectorsPermissions = {
  ConnectionReadAll: "connectors_connection:read:all",
  ConnectionReadOwn: "connectors_connection:read:own",
  ConnectionListAll: "connectors_connection:list:all",
  ConnectionListOwn: "connectors_connection:list:own",
  ConnectionCreate: "connectors_connection:create",
  ConnectionUpdateAll: "connectors_connection:update:all",
  ConnectionUpdateOwn: "connectors_connection:update:own",
  ConnectionDeleteAll: "connectors_connection:delete:all",
  ConnectionDeleteOwn: "connectors_connection:delete:own",
  ConnectionUseAll: "connectors_connection:use:all",
  ConnectionUseOwn: "connectors_connection:use:own",
} as const;

type ConnectorsPermissionName = (typeof ConnectorsPermissions)[keyof typeof ConnectorsPermissions];

declare module "#layers/core/shared/rbac" {
  interface PermissionRegistry {
    connectors: ConnectorsPermissionName;
  }
}

export const ConnectorsRolePermissions = {
  [Roles.Admin]: [
    ConnectorsPermissions.ConnectionReadAll,
    ConnectorsPermissions.ConnectionListAll,
    ConnectorsPermissions.ConnectionCreate,
    ConnectorsPermissions.ConnectionUpdateAll,
    ConnectorsPermissions.ConnectionDeleteAll,
    ConnectorsPermissions.ConnectionUseAll,
  ],
  [Roles.Auditor]: [
    ConnectorsPermissions.ConnectionReadAll,
    ConnectorsPermissions.ConnectionListAll,
    ConnectorsPermissions.ConnectionUpdateOwn,
    ConnectorsPermissions.ConnectionDeleteOwn,
    ConnectorsPermissions.ConnectionUseOwn,
  ],
  [Roles.Creator]: [
    ConnectorsPermissions.ConnectionReadOwn,
    ConnectorsPermissions.ConnectionListOwn,
    ConnectorsPermissions.ConnectionCreate,
    ConnectorsPermissions.ConnectionUpdateOwn,
    ConnectorsPermissions.ConnectionDeleteOwn,
    ConnectorsPermissions.ConnectionUseOwn,
  ],
  [Roles.Member]: [
    ConnectorsPermissions.ConnectionReadOwn,
    ConnectorsPermissions.ConnectionListOwn,
    ConnectorsPermissions.ConnectionUpdateOwn,
    ConnectorsPermissions.ConnectionDeleteOwn,
    ConnectorsPermissions.ConnectionUseOwn,
  ],
} as const satisfies Record<RoleName, readonly ConnectorsPermissionName[]>;
