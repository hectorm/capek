import { describe, expect, it } from "vitest";

import type { ConnectorDriver } from "#layers/connectors/server/lib/drivers";
import connectorsApp from "#layers/connectors/app/feature";
import connectorsServer from "#layers/connectors/server/feature";
import { collectConnectorDrivers } from "#layers/connectors/server/lib/drivers";

describe("connector types", () => {
  it("are the same in the browser and in the server", () => {
    const editors = connectorsApp.connectors?.map((editor) => editor.type).toSorted();
    const drivers = collectConnectorDrivers([connectorsServer])
      .map((driver) => driver.type)
      .toSorted();
    expect(drivers).toEqual(editors);
  });

  it("are unique and start with the name of the feature that adds them", () => {
    const driver = (type: string): ConnectorDriver => ({
      type,
      capabilities: {},
      redactConfig: (config) => config,
      resolveConfig: (config) => config,
      testConnection: () => Promise.resolve(),
    });
    const collect = (...types: string[]): string[] => {
      return collectConnectorDrivers([connectorsServer, { name: "example", connectors: types.map(driver) }])
        .map((registered) => registered.type)
        .slice(-types.length);
    };

    expect(collect("example", "example_other")).toEqual(["example", "example_other"]);
    expect(() => collect("example", "example")).toThrow('Duplicate connector type "example"');
    expect(() => collect("postgres")).toThrow('Duplicate connector type "postgres"');
    expect(() => collect("other")).toThrow('must be named "example" or start with "example_"');
  });
});
