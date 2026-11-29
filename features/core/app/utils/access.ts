import type { Principal, PrincipalAccess, PrincipalRole, UserPrincipal } from "#layers/core/shared/rbac";

export const EVERYONE_PRINCIPAL_ID = "everyone";

// Search fields identify each principal as <type>:<id> and everyone by its type
export const toPrincipalIds = (access: Principal[]): { editors: string[]; users: string[] } => {
  const withRole = (role: PrincipalRole): string[] => {
    return access
      .filter((a) => a.role === role)
      .map((a) => (a.type === "everyone" ? EVERYONE_PRINCIPAL_ID : `${a.type}:${a.id}`));
  };
  return { editors: withRole("editor"), users: withRole("user") };
};

export const fromPrincipalIds = (selection: { editors: string[]; users: string[] }): PrincipalAccess[] => {
  const toAccess = (compositeId: string, role: PrincipalRole): PrincipalAccess => {
    const [type, id] = compositeId.split(":");
    return { id: id ?? "", type: type as "user" | "group", role };
  };
  return [
    ...selection.editors.map((compositeId) => toAccess(compositeId, "editor")),
    ...selection.users.map((compositeId): PrincipalAccess => {
      return compositeId === EVERYONE_PRINCIPAL_ID ? { type: "everyone", role: "user" } : toAccess(compositeId, "user");
    }),
  ];
};

export const toPrincipalAccess = (principal: Principal): PrincipalAccess => {
  return principal.type === "everyone"
    ? { type: principal.type, role: principal.role }
    : { id: principal.id, type: principal.type, role: principal.role };
};

// The :own permission treats resource editors as owners
export const toOwnerIds = (access: Principal[]): string[] => {
  return access.flatMap((a) => (a.type !== "everyone" && a.role === "editor" ? [a.id] : []));
};

export const creatorAccess = (user: Pick<UserPrincipal, "id" | "username" | "email">): Principal[] => {
  const { id, username, email } = user;
  return [
    { id, type: "user", role: "editor", username, email },
    { id, type: "user", role: "user", username, email },
  ];
};
