import type { APIRequestContext, Page } from "@playwright/test";
import { expect } from "@playwright/test";

import { openRowActions } from "#layers/core/tests/integration/resource-table";

export const insertConnection = async (
  request: APIRequestContext,
  connection: { name: string; type: string; config: Record<string, unknown> },
): Promise<string> => {
  const created = await request.post("/api/trpc/connectors.connection.create", { data: { json: connection } });
  expect(created.ok()).toBe(true);

  const { result } = (await created.json()) as { result: { data: { json: { id: string } } } };
  return result.data.json.id;
};

export const openConnectionEditor = async (page: Page, name: string): Promise<void> => {
  await openRowActions(page, name);
  await page.getByRole("menuitem", { name: "Edit" }).click();
};
