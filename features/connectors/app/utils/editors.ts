import type { AsyncComponentLoader, Component } from "vue";
import type { z } from "zod/v4";
import { defineAsyncComponent } from "vue";

import type { ConnectorConfig } from "#layers/connectors/shared/connector";
import { getAppFeatures } from "#layers/core/app/composables/features";

export interface ConnectorEditor {
  type: string;
  label: string;
  // The type select and the list of connections show this icon beside the label
  icon: string;
  // The form shows a documentation field for the connections of the type
  supportsDocumentation?: boolean;
  defaults: ConnectorConfig;
  getConfigSchema: (
    stored: ConnectorConfig | undefined,
    translate: (key: string) => string,
  ) => z.ZodType<ConnectorConfig>;
  // The form disables its test button while this returns nothing
  getTestConfig: (config: ConnectorConfig) => ConnectorConfig | undefined;
  // The form binds the configuration as the model and passes disabled and componentProps
  component: AsyncComponentLoader<Component>;
  componentProps?: Record<string, unknown>;
}

declare module "#layers/core/app/utils/features" {
  interface AppFeature {
    connectors?: readonly ConnectorEditor[];
  }
}

type RegisteredConnectorEditor = Omit<ConnectorEditor, "component"> & { component: Component };

let registered: readonly RegisteredConnectorEditor[] | undefined;

export const getConnectorEditors = (): readonly RegisteredConnectorEditor[] => {
  if (registered) {
    return registered;
  }

  const editors: RegisteredConnectorEditor[] = [];
  for (const feature of getAppFeatures()) {
    for (const editor of feature.connectors ?? []) {
      if (editors.some((other) => other.type === editor.type)) {
        throw new Error(`Duplicate connector type "${editor.type}" in feature "${feature.name}"`);
      }

      editors.push({ ...editor, component: defineAsyncComponent(editor.component) });
    }
  }

  registered = editors.toSorted((a, b) => a.label.localeCompare(b.label));
  return registered;
};
