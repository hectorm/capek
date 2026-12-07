import type { AgentToolset } from "#layers/ai/server/lib/tools";
import type { Tool } from "#layers/ai/server/lib/tools/define";
import type { MCPServerAuthType, MCPTool } from "#layers/ai/shared/mcp";
import type { OpenAIFunctionParameters } from "#layers/ai/shared/openai";
import type { HttpHeader } from "#layers/core/shared/http";
import { VirtualFileSystem } from "#layers/ai/server/lib/code/vfs";

export interface MCPServerBinding {
  id: string;
  name: string;
  url: string;
  headers: HttpHeader[];
  authType: MCPServerAuthType;
  stateful: boolean;
  toolCallTimeoutSec: number | null;
  tools: MCPTool[];
}

export interface SkillBinding {
  id: string;
  name: string;
  description: string;
  documentation: string | null;
  parameters: OpenAIFunctionParameters;
  code: string | null;
}

export const createVFS = (
  servers: MCPServerBinding[],
  skills: SkillBinding[],
  toolsets: AgentToolset[] = [],
): VirtualFileSystem => {
  const vfs = new VirtualFileSystem();

  const write = (path: string, content: string): void => {
    if (!vfs.writeFile(path, content, { readonly: true })) {
      throw new Error(`The file "${path}" of the sandbox could not be written`);
    }
  };

  const serverExports: string[] = [];
  const serverIds = uniqueIds();
  for (const server of servers) {
    const serverName = serverIds(server.name);
    const toolExports: string[] = [];

    const toolIds = uniqueIds();
    toolIds("index");
    for (const tool of server.tools) {
      const toolName = toolIds(tool.name);
      const toolPath = `/servers/${serverName}/${toolName}.js`;
      write(toolPath, generateToolModule(server.name, tool));

      toolExports.push(
        `${briefComment(tool.description, tool.name)}\nexport { default as $${toolName} } from "./${toolName}.js";`,
      );
    }

    write(`/servers/${serverName}/index.js`, `${toolExports.join("\n\n")}\n`);
    serverExports.push(`export * from "./${serverName}/index.js";`);
  }
  write("/servers/index.js", `${serverExports.join("\n")}\n`);

  const skillExports: string[] = [];
  const skillIds = uniqueIds();
  for (const skill of skills) {
    const skillName = skillIds(skill.name);

    const skillMd = generateSkillMarkdown(skill, skillName);
    write(`/skills/${skillName}/SKILL.md`, skillMd);

    if (skill.code) {
      write(`/skills/${skillName}/scripts/main.js`, skill.code);

      skillExports.push(
        `${briefComment(skill.description, skill.name)}\nexport { default as $${skillName} } from "./${skillName}/scripts/main.js";`,
      );
    }
  }
  write("/skills/index.js", `${skillExports.join("\n\n")}\n`);

  if (toolsets.length > 0) {
    const toolsetExports: string[] = [];
    for (const toolset of toolsets) {
      const provider = sanitizeId(toolset.provider);
      const toolExports: string[] = [];

      for (const tool of toolset.tools) {
        const toolName = sanitizeId(tool.name);
        write(`/tools/${provider}/${toolName}.js`, generateFeatureToolModule(tool));

        toolExports.push(
          `${briefComment(tool.description, tool.name)}\nexport { default as $${toolName} } from "./${toolName}.js";`,
        );
      }
      write(`/tools/${provider}/index.js`, `${toolExports.join("\n\n")}\n`);

      if (toolset.instructions) {
        write(`/tools/${provider}/README.md`, toolset.instructions);
      }
      const documentIds = uniqueIds();
      for (const [name, content] of Object.entries(toolset.documents ?? {})) {
        const title = name.replace(/\.md$/, "");
        write(`/tools/${provider}/docs/${documentIds(title)}.md`, `# ${title}\n\n${content}`);
      }

      toolsetExports.push(`export * from "./${provider}/index.js";`);
    }
    write("/tools/index.js", `${toolsetExports.join("\n")}\n`);
  }

  return vfs;
};

const generateFeatureToolModule = (tool: Tool): string => {
  const jsdoc = generateJSDoc(tool.name, tool.description, tool.parameters);
  return [
    jsdoc,
    "export default async function (params) {",
    `  const result = await __toolCall(${JSON.stringify(tool.name)}, JSON.stringify(params || {}));`,
    "  try { return JSON.parse(result); } catch { return result; }",
    "}",
  ].join("\n");
};

const generateToolModule = (serverName: string, tool: MCPTool): string => {
  const jsdoc = generateJSDoc(tool.name, tool.description ?? "", tool.inputSchema);
  return [
    jsdoc,
    "export default async function (params) {",
    `  const result = await __mcpCall(${JSON.stringify(serverName)}, ${JSON.stringify(tool.name)}, JSON.stringify(params || {}));`,
    "  try { return JSON.parse(result); } catch { return result; }",
    "}",
  ].join("\n");
};

const generateSkillMarkdown = (skill: SkillBinding, skillName: string): string => {
  const lines: string[] = [];

  lines.push("---");
  lines.push(`name: ${skill.name}`);
  lines.push(`description: ${skill.description}`);
  lines.push("---");
  lines.push("");

  if (skill.documentation) {
    lines.push(skill.documentation);
  } else {
    lines.push(`# ${skill.name}`);
    lines.push("");
    lines.push(skill.description || "No description available.");
  }

  if (skill.code) {
    lines.push("");
    lines.push("## Usage");
    lines.push("");
    lines.push("```js");
    lines.push(`const { $${skillName} } = await import('/skills/index.js');`);
    lines.push(`await $${skillName}({ /* params */ });`);
    lines.push("```");
  }

  return lines.join("\n");
};

const sanitizeId = (name: string): string => {
  let id = name.replace(/[^a-zA-Z0-9_]/g, "_");
  if (id.length === 0) {
    id = "_unnamed";
  }
  return id;
};

export const uniqueIds = (maxLength = Infinity): ((name: string) => string) => {
  const used = new Set<string>();
  return (name) => {
    const base = sanitizeId(name);
    let id = base.slice(0, maxLength);
    for (let counter = 2; used.has(id); counter++) {
      const suffix = `_${String(counter)}`;
      id = `${base.slice(0, maxLength - suffix.length)}${suffix}`;
    }
    used.add(id);
    return id;
  };
};

interface ToolInputSchema {
  type: "object";
  properties?: Record<string, unknown>;
  required?: string[];
}

const escapeJSDoc = (text: string): string => {
  return text.replace(/\/\*/g, "/ *").replace(/\*\//g, "* /");
};

const briefComment = (description: string | undefined, name: string): string => {
  const firstLine = description?.split("\n")[0]?.slice(0, 100);
  const brief = firstLine === undefined || firstLine === "" ? name : firstLine;
  return `/** ${escapeJSDoc(brief)} */`;
};

const generateJSDoc = (name: string, description: string, schema: ToolInputSchema): string => {
  const lines: string[] = [];

  if (description) {
    lines.push(...wrapText(description, 77));
  } else {
    lines.push(name);
  }
  lines.push("");

  const properties = schema.properties ?? {};
  const required = new Set(schema.required ?? []);

  if (Object.keys(properties).length > 0) {
    lines.push("@param {Object} params");
    for (const [propName, propSchema] of Object.entries(properties)) {
      const info = extractPropInfo(propSchema);
      const opt = required.has(propName) ? "" : " (optional)";
      lines.push(`@param {${info.type}} params.${propName}${opt}`);

      if (info.description) {
        for (const line of wrapText(info.description, 70)) {
          lines.push(`  ${line}`);
        }
      }
      if (info.enumValues?.length) {
        lines.push(`  Allowed: ${info.enumValues.map((v) => `"${v}"`).join(", ")}`);
      }
      if (info.defaultValue !== undefined) {
        lines.push(`  Default: ${JSON.stringify(info.defaultValue)}`);
      }
    }
  } else {
    lines.push("@param {Object} params - No parameters required");
  }

  lines.push("@returns {*} Tool result");

  return ["/**", ...lines.map((line) => ` * ${escapeJSDoc(line)}`.trimEnd()), " */"].join("\n");
};

interface PropInfo {
  type: string;
  description: string | null;
  enumValues: string[] | null;
  defaultValue: unknown;
}

const extractPropInfo = (schema: unknown): PropInfo => {
  if (!schema || typeof schema !== "object") {
    return { type: "*", description: null, enumValues: null, defaultValue: undefined };
  }

  const record = schema as Record<string, unknown>;
  return {
    type: schemaToType(record),
    description: typeof record.description === "string" ? record.description : null,
    enumValues: Array.isArray(record.enum) ? record.enum.filter((v): v is string => typeof v === "string") : null,
    defaultValue: record.default,
  };
};

const schemaToType = (schema: Record<string, unknown>): string => {
  if (Array.isArray(schema.enum) && schema.enum.length <= 5) {
    return schema.enum.map((v) => (typeof v === "string" ? `"${v}"` : String(v))).join("|");
  }

  switch (schema.type) {
    case "string":
      return "string";
    case "number":
    case "integer":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array":
      if (schema.items && typeof schema.items === "object") {
        return `Array<${schemaToType(schema.items as Record<string, unknown>)}>`;
      }
      return "Array";
    case "object":
      if (schema.properties && typeof schema.properties === "object") {
        const props = schema.properties as Record<string, unknown>;
        const required = new Set((schema.required as string[] | undefined) ?? []);
        const entries = Object.entries(props).slice(0, 4);
        if (entries.length > 0 && entries.length <= 4) {
          const propTypes = entries.map(([key, value]) => {
            const opt = required.has(key) ? "" : "?";
            return `${key}${opt}: ${schemaToType(value as Record<string, unknown>)}`;
          });
          return `{ ${propTypes.join(", ")} }`;
        }
      }
      return "Object";
  }

  if (Array.isArray(schema.oneOf) || Array.isArray(schema.anyOf)) {
    const variants = (schema.oneOf ?? schema.anyOf) as Record<string, unknown>[];
    const types = [...new Set(variants.filter((v) => typeof v === "object").map((v) => schemaToType(v)))];
    return types.length <= 3 ? types.join("|") : "*";
  }

  return "*";
};

const wrapText = (text: string, maxWidth: number): string[] => {
  const lines: string[] = [];
  for (const para of text.split(/\n\n+/)) {
    const normalized = para.replace(/\s+/g, " ").trim();
    if (!normalized) {
      continue;
    }

    let line = "";
    for (const word of normalized.split(" ")) {
      if (!line) {
        line = word;
      } else if (line.length + 1 + word.length <= maxWidth) {
        line += ` ${word}`;
      } else {
        lines.push(line);
        line = word;
      }
    }
    if (line) {
      lines.push(line);
    }
  }
  return lines;
};
