import { expect, test } from "@playwright/test";

import { answer, sendMessage, startChat } from "#layers/ai/tests/integration/chat";
import { openPage } from "#layers/core/tests/integration/navigation";
import { openRowActions } from "#layers/core/tests/integration/resource-table";

const SEARCH_RESULT = 'Mock search result for: "mock test query"';

test.describe("agent MCP", () => {
  test("calls an MCP tool through a specialist", async ({ page }) => {
    await startChat(page, "Mock triage agent", "Call mock_search.");

    await expect(answer(page, SEARCH_RESULT)).toBeVisible();
  });

  test("answers without an MCP server until the user connects it", async ({ page }) => {
    await startChat(page, "Mock specialist OAuth agent", "Call mock_search.");
    const chatPath = new URL(page.url()).pathname;

    await expect(answer(page, "This is a mock response")).toBeVisible();
    const popup = page.waitForEvent("popup");
    await page.getByRole("link", { name: "Connect", exact: true }).click();
    // The popup of the mock authorization server approves at once and closes itself
    await (await popup).waitForEvent("close");
    await expect(answer(page, SEARCH_RESULT)).toBeVisible();
    await expect(page.getByText("Connect Mock OAuth MCP")).toBeHidden();

    await page.getByRole("button", { name: "Admin" }).click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    await page.getByRole("link", { name: "My connections" }).click();
    await openRowActions(page, "Mock OAuth MCP");
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText('Are you sure you want to delete the connection "Mock OAuth MCP"?');
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("cell", { name: "Mock OAuth MCP", exact: true })).toBeHidden();

    // A chat asks for the server again after the user deleted its connection
    await openPage(page, chatPath);
    await sendMessage(page, "Call mock_search.");
    await expect(page.getByText("Connect Mock OAuth MCP")).toBeVisible();
  });
});
