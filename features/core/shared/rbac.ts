import { z } from "zod/v4";

export const Roles = {
  Admin: "admin",
  Auditor: "auditor",
  Creator: "creator",
  Member: "member",
} as const;

export type RoleName = (typeof Roles)[keyof typeof Roles];

export const CorePermissions = {
  UserReadAll: "user:read:all",
  UserReadOwn: "user:read:own",
  UserListAll: "user:list:all",
  UserCreate: "user:create",
  UserUpdateAll: "user:update:all",
  UserUpdateOwn: "user:update:own",
  UserDeleteAll: "user:delete:all",

  GroupReadAll: "group:read:all",
  GroupReadOwn: "group:read:own",
  GroupListAll: "group:list:all",
  GroupListOwn: "group:list:own",
  GroupCreate: "group:create",
  GroupUpdateAll: "group:update:all",
  GroupDeleteAll: "group:delete:all",

  SettingsReadAll: "settings:read:all",
  SettingsReadPublic: "settings:read:public",
  SettingsListAll: "settings:list:all",
  SettingsListPublic: "settings:list:public",
  SettingsCreate: "settings:create",
  SettingsUpdateAll: "settings:update:all",
  SettingsDeleteAll: "settings:delete:all",
} as const;

type CorePermissionName = (typeof CorePermissions)[keyof typeof CorePermissions];

// Each feature registers its permission names here through declaration merging
export interface PermissionRegistry {
  core: CorePermissionName;
}

export type PermissionName = PermissionRegistry[keyof PermissionRegistry];

export const CoreRolePermissions = {
  [Roles.Admin]: [
    CorePermissions.UserReadAll,
    CorePermissions.UserListAll,
    CorePermissions.UserCreate,
    CorePermissions.UserUpdateAll,
    CorePermissions.UserDeleteAll,

    CorePermissions.GroupReadAll,
    CorePermissions.GroupListAll,
    CorePermissions.GroupCreate,
    CorePermissions.GroupUpdateAll,
    CorePermissions.GroupDeleteAll,

    CorePermissions.SettingsReadAll,
    CorePermissions.SettingsListAll,
    CorePermissions.SettingsCreate,
    CorePermissions.SettingsUpdateAll,
    CorePermissions.SettingsDeleteAll,
  ],
  [Roles.Auditor]: [
    CorePermissions.UserReadAll,
    CorePermissions.UserListAll,

    CorePermissions.GroupReadAll,
    CorePermissions.GroupListAll,

    CorePermissions.SettingsReadAll,
    CorePermissions.SettingsListAll,
  ],
  [Roles.Creator]: [
    CorePermissions.UserReadAll,
    CorePermissions.UserListAll,

    CorePermissions.GroupReadAll,
    CorePermissions.GroupListAll,

    CorePermissions.SettingsReadPublic,
    CorePermissions.SettingsListPublic,
  ],
  [Roles.Member]: [
    CorePermissions.UserReadOwn,

    CorePermissions.GroupReadOwn,
    CorePermissions.GroupListOwn,

    CorePermissions.SettingsReadPublic,
    CorePermissions.SettingsListPublic,
  ],
} as const satisfies Record<RoleName, readonly CorePermissionName[]>;

export type PrincipalRole = "editor" | "user";

export interface UserPrincipal {
  id: string;
  type: "user";
  role: PrincipalRole;
  username: string;
  email: string;
}

interface GroupPrincipal {
  id: string;
  type: "group";
  role: PrincipalRole;
  groupname: string;
}

// Every signed-in user as a principal with only the user role
interface EveryonePrincipal {
  type: "everyone";
  role: "user";
}

export type Principal = UserPrincipal | GroupPrincipal | EveryonePrincipal;

// Access entry that a client sends to save the access of a shared resource
export const PrincipalAccessSchema = z.discriminatedUnion("type", [
  z.object({
    id: z.uuid(),
    type: z.enum(["user", "group"]),
    role: z.enum(["editor", "user"]),
  }),
  z.object({
    type: z.literal("everyone"),
    role: z.literal("user"),
  }),
]);

export type PrincipalAccess = z.infer<typeof PrincipalAccessSchema>;

export const principalAccessKey = (access: PrincipalAccess): string => {
  return access.type === "everyone" ? access.type : `${access.type}:${access.id.toLowerCase()}:${access.role}`;
};
