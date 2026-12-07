import { expect, test } from "@playwright/test";

import { openPage } from "#layers/core/tests/integration/navigation";
import { filterByName, openRowActions } from "#layers/core/tests/integration/resource-table";

test.describe("MCP server studio", () => {
  test("saves a local server with OAuth and switches it back to headers", async ({ page }) => {
    const name = `local-mcp-${crypto.randomUUID()}`;
    const url = "http://mcp.internal:8931/mcp";
    await openPage(page, "/studio/ai/mcp-servers");
    await filterByName(page, name);
    await page.getByRole("button", { name: "Create" }).click();

    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: /^Name/ }).fill(name);
    await dialog.getByLabel("URL", { exact: true }).fill(url);
    await dialog.getByRole("radio", { name: "OAuth", exact: true }).click();
    await expect(dialog).toContainText('redirect URI "http://localhost:51234/api/ai/mcp-servers/callback"');
    const resourceIndicator = dialog.getByRole("switch", { name: "Resource indicator", exact: true });
    await resourceIndicator.click();
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("cell", { name: url, exact: true })).toBeVisible();

    await openRowActions(page, name);
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await expect(dialog.getByRole("radio", { name: "OAuth", exact: true })).toBeChecked();
    await expect(resourceIndicator).not.toBeChecked();
    await dialog.getByLabel("Authorization server", { exact: true }).fill("incomplete");
    await dialog.getByRole("radio", { name: "Headers", exact: true }).click();
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();
  });
});
