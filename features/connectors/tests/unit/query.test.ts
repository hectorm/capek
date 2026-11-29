import { once } from "node:events";

import { describe, expect, it } from "vitest";

import type { SqlConnector } from "#layers/connectors/server/lib/sql";
import { executeQuery } from "#layers/connectors/server/lib/sql/query";
import { PostgresConnectorType } from "#layers/connectors/shared/sql/definitions/postgres";

// A connector whose server never answers
const unresponsiveConnector: SqlConnector = {
  definition: PostgresConnectorType,
  driver: {
    validationQuery: "SELECT 1",
    execute: async (_config, _sql, { signal }) => {
      if (signal) {
        await once(signal, "abort");
      }
      throw signal?.reason as Error;
    },
  },
};

describe("executeQuery", () => {
  it("gives up once the time to connect and run the statement is over", async () => {
    const query = executeQuery(unresponsiveConnector, {}, "SELECT 1", {
      statementTimeoutMs: 50,
      requestTimeoutMs: 50,
    });
    await expect(query).rejects.toThrow("The query took longer than the time it is allowed to run");
  });

  it("stops when its signal aborts", async () => {
    const controller = new AbortController();
    const stopped = new Error("stopped");
    const query = executeQuery(unresponsiveConnector, {}, "SELECT 1", {
      statementTimeoutMs: 5_000,
      requestTimeoutMs: 5_000,
      signal: controller.signal,
    });
    controller.abort(stopped);
    await expect(query).rejects.toBe(stopped);
  });
});
