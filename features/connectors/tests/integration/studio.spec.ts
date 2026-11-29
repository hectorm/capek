import { expect, test } from "@playwright/test";

import { insertConnection, openConnectionEditor } from "#layers/connectors/tests/integration/connections";
import { HTTP_REDACTED_VALUE } from "#layers/core/shared/http";
import { openPage } from "#layers/core/tests/integration/navigation";
import { filterByName } from "#layers/core/tests/integration/resource-table";

test.describe("connection studio", () => {
  test("creates a PostgreSQL connection", async ({ page }) => {
    const name = `orders-${crypto.randomUUID()}`;
    await openPage(page, "/studio/connectors");
    await filterByName(page, name);
    await page.getByRole("button", { name: "Create" }).click();

    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: /^Name/ }).fill(name);
    await dialog.getByRole("combobox", { name: "Type" }).click();
    await expect(page.getByRole("option", { name: "SQL Server", exact: true })).toBeVisible();
    await page.getByRole("option", { name: "PostgreSQL" }).click();
    await dialog.getByRole("combobox", { name: "Authentication" }).click();
    await expect(page.getByRole("option", { name: /Microsoft Entra ID/ })).toHaveCount(0);
    await page.getByRole("option", { name: "No authentication" }).click();
    const connectionString = dialog.getByRole("textbox", { name: "Connection string" });
    await expect(connectionString).toHaveAttribute("placeholder", "postgres://<host>:5432/<database>");
    await connectionString.fill("postgres://db.example.com:5432/orders");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();

    await expect(dialog).toBeHidden();
    const row = page.getByRole("row").filter({ hasText: name });
    await expect(row.getByRole("cell", { name: "PostgreSQL" })).toBeVisible();

    await page.getByRole("button", { name: "Filter by Type" }).click();
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page.getByRole("option", { name: "PostgreSQL", exact: true })).toBeVisible();
  });

  test("edits SQL Server authentication without reusing an inactive secret", async ({ page, request }) => {
    const name = `reports-${crypto.randomUUID()}`;
    const clientId = crypto.randomUUID();
    await insertConnection(request, {
      name,
      type: "sqlserver",
      config: {
        connectionString: "Server=db.example.com;Database=reports",
        authType: "azure-service-principal",
        azureTenantId: crypto.randomUUID(),
        azureClientId: clientId,
        azureClientSecret: "test-only",
      },
    });
    await openPage(page, "/studio/connectors");
    await filterByName(page, name);
    await openConnectionEditor(page, name);

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Client secret")).toHaveValue(HTTP_REDACTED_VALUE);
    await dialog.getByRole("combobox", { name: "Authentication" }).click();
    await page.getByRole("option", { name: "Microsoft Entra ID managed identity" }).click();
    await expect(dialog.getByLabel("Client ID")).toHaveValue(clientId);
    await expect(dialog.getByLabel("Client secret")).toHaveCount(0);
    await dialog.getByLabel("Connection string").fill("Server=new.example.com;Database=reports");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();
  });

  test("shares a connection with everyone signed in", async ({ page, request }) => {
    const name = `open-${crypto.randomUUID()}`;
    await insertConnection(request, {
      name,
      type: "postgres",
      config: { connectionString: "postgres://db.example.com:5432/open", authType: "none" },
    });
    await openPage(page, "/studio/connectors");
    await filterByName(page, name);
    await openConnectionEditor(page, name);

    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Editors", { exact: true }).click();
    await expect(page.getByRole("option", { name: /admin@localhost/ })).toBeVisible();
    await expect(page.getByRole("option", { name: "Everyone signed in" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await dialog.getByLabel("Users", { exact: true }).click();
    await page.getByRole("option", { name: "Everyone signed in" }).click();
    await page.keyboard.press("Escape");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();

    await openConnectionEditor(page, name);
    await expect(dialog.getByLabel("Users", { exact: true })).toContainText("Everyone signed in");
  });
});
