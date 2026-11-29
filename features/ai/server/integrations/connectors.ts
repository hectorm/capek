import type { ToolContext } from "#layers/ai/server/lib/tools/define";
import type { Connection } from "#layers/connectors/shared/schema";
import type { ServerFeature } from "#layers/core/server/lib/features/define";
import { defineToolProvider } from "#layers/ai/server/lib/tools/define";
import { TABLE_PART_MAX_ROWS } from "#layers/ai/shared/tools";
import {
  listQueryConnectionNames,
  listQueryConnections,
  queryConnection,
} from "#layers/connectors/server/lib/query-connections";
import { ConnectionResource } from "#layers/connectors/server/lib/resources";

export const AI_SQL_QUERY_TOOL = "ai_sql_query";

const QUERY_MAX_ROWS = 100;
const QUERY_MAX_BYTES = 1_000_000;
const SHOWN_QUERY_MAX_BYTES = 5_000_000;

const QUERY_STATEMENT_TIMEOUT_MS = 30_000;
const QUERY_REQUEST_TIMEOUT_MS = 10_000;

const queryRows = async (
  connection: Pick<Connection, "id" | "type">,
  sql: string,
  context: ToolContext,
  options: { shown: boolean },
): Promise<{ rows: Record<string, unknown>[]; truncated: boolean }> => {
  const maxRows = options.shown ? TABLE_PART_MAX_ROWS : QUERY_MAX_ROWS;
  const rows = await queryConnection(context.user, connection, sql, {
    maxRows: maxRows + 1,
    maxBytes: options.shown ? SHOWN_QUERY_MAX_BYTES : QUERY_MAX_BYTES,
    statementTimeoutMs: QUERY_STATEMENT_TIMEOUT_MS,
    requestTimeoutMs: QUERY_REQUEST_TIMEOUT_MS,
    signal: context.signal,
  });

  return { rows: rows.slice(0, maxRows), truncated: rows.length > maxRows };
};

export const aiConnectorsToolProvider = defineToolProvider({
  name: "ai_connectors",
  label: "ai.tools.connectors.label",
  resource: ConnectionResource,
  listResources: listQueryConnectionNames,
  async load(db, resourceIds) {
    const connections = await listQueryConnections(db, resourceIds);

    if (connections.length === 0) {
      return { tools: [] };
    }

    return {
      tools: [
        {
          name: AI_SQL_QUERY_TOOL,
          description: [
            "Execute a read-only SQL query on a connection.",
            `Returns a JSON object with up to ${String(QUERY_MAX_ROWS)} \`rows\`, and \`truncated\` set when there are more.`,
            `With \`show\` and a \`name\`, up to ${String(TABLE_PART_MAX_ROWS)} rows are shown to the user as a table and only their number is returned as \`shown\`.`,
            "Available connections:",
            ...connections.map((connection) => `- "${connection.name}" (${connection.type})`),
          ].join("\n"),
          parameters: {
            type: "object",
            properties: {
              connection: {
                type: "string",
                enum: connections.map((connection) => connection.name),
                description: "The connection to query",
              },
              sql: {
                type: "string",
                description: "The SQL query to execute",
              },
              show: {
                type: "boolean",
                description: "Show the rows to the user as a table instead of returning them",
              },
              name: {
                type: "string",
                description: "The name of the table that is shown, which its file takes when the user downloads it",
              },
            },
            required: ["connection", "sql"],
          },
          async execute(args, context) {
            if (typeof args.connection !== "string") {
              throw new Error("Missing required 'connection' field");
            }
            if (typeof args.sql !== "string") {
              throw new Error("Missing required 'sql' field");
            }

            const connection = connections.find((candidate) => candidate.name === args.connection);
            if (!connection) {
              throw new Error(`Connection "${args.connection}" not found`);
            }

            if (args.show === true) {
              const { name } = args;
              if (typeof name !== "string" || !name.trim()) {
                throw new Error("Missing required 'name' field");
              }
              if (!context.show) {
                throw new Error("Tables cannot be shown here");
              }

              const { rows, truncated } = await queryRows(connection, args.sql, context, { shown: true });
              const [first] = rows;
              if (first) {
                context.show({
                  type: "table",
                  name,
                  columns: Object.keys(first),
                  rows: rows.map((row) => Object.values(row)),
                });
              }
              return JSON.stringify({ shown: rows.length, truncated });
            }

            return JSON.stringify(await queryRows(connection, args.sql, context, { shown: false }));
          },
          describe(args) {
            return typeof args.sql === "string" ? `\`\`\`sql\n${args.sql}\n\`\`\`` : undefined;
          },
        },
      ],
      instructions: [
        "## SQL connections",
        "",
        `You have access to SQL connections via the \`${AI_SQL_QUERY_TOOL}\` tool.`,
        "Use the schema and examples of each connection to generate correct SQL for it.",
        "IMPORTANT:",
        "- Always call the tool to run queries, never include raw SQL in your response without executing it first.",
        `- You get at most ${String(QUERY_MAX_ROWS)} rows of a query, aggregate and filter in SQL rather than over those rows.`,
        `- To give rows to the user, run the query with \`show\` and a \`name\` for their table instead of writing them in your response, the user gets a table of up to ${String(TABLE_PART_MAX_ROWS)} rows to sort, filter and download as a file with that name.`,
        "- The user sees the table where the tool is called, so do not repeat its rows in your response.",
        "- Always respond in the same language the user is using.",
        "",
        "Available connections:",
        ...connections.map((connection) => `- "${connection.name}" (${connection.type})`),
      ].join("\n"),
      documents: Object.fromEntries(
        connections.flatMap((connection) => {
          return connection.documentation ? [[`${connection.name}.md`, connection.documentation]] : [];
        }),
      ),
    };
  },
});

export default { tools: [aiConnectorsToolProvider] } satisfies Pick<ServerFeature, "tools">;
