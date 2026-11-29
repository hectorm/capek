import { describe, expect, it } from "vitest";

import { ConnectorsRolePermissions } from "#layers/connectors/shared/rbac";
import { Roles } from "#layers/core/shared/rbac";

describe("RBAC", () => {
  it("keeps members to their own records", () => {
    const granted = ConnectorsRolePermissions[Roles.Member].filter((name) => /:(all|create)$/.test(name));
    expect(granted).toEqual([]);
  });

  it("only gives auditors more reading than members", () => {
    const member: readonly string[] = ConnectorsRolePermissions[Roles.Member];
    const extra = ConnectorsRolePermissions[Roles.Auditor].filter((name) => !member.includes(name));
    expect(extra.filter((name) => !/:(read|list):all$/.test(name))).toEqual([]);
  });
});
