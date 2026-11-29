import http from "node:http";
import https from "node:https";

import type { ClickHouseClient, ClickHouseSettings } from "@clickhouse/client";
import { ClickHouseError, ClickHouseLogLevel, createClient, parseError } from "@clickhouse/client";

import type { ConnectorQuerySettings } from "#layers/connectors/server/lib/drivers";
import type { SqlDriver } from "#layers/connectors/server/lib/sql";
import type { ConnectorConfig } from "#layers/connectors/shared/connector";
import { connectionUrl } from "#layers/connectors/server/lib/sql/drivers/common";
import { ResultTooLargeError } from "#layers/connectors/server/lib/sql/errors";
import { ClickHouseConnectorType } from "#layers/connectors/shared/sql/definitions/clickhouse";
import { readErrorBody } from "#layers/core/server/lib/http";
import { allowedHost } from "#layers/core/server/lib/network";

const URL_OPTIONS = new Set(["application", "compression_request", "compression_response"]);

const READONLY_ERROR = "164";
const INVALID_RESPONSE_ERROR = "Invalid response from ClickHouse";

export class ClickHouseDriver implements SqlDriver {
  readonly validationQuery = "SELECT 1";

  async execute(
    connectorConfig: ConnectorConfig,
    sql: string,
    settings: ConnectorQuerySettings,
  ): Promise<Record<string, unknown>[]> {
    const config = ClickHouseConnectorType.configSchema.parse(connectorConfig);

    const url = connectionUrl(config, URL_OPTIONS);
    const isHttps = url.protocol === "https:";
    const host = allowedHost(url.hostname, url.port || (isHttps ? "443" : "80"));

    // The HTTP deadline covers connection setup and query execution
    const client = createClient({
      url,
      http_agent: new (isHttps ? https.Agent : http.Agent)({ keepAlive: true, lookup: host.lookup }),
      request_timeout: settings.requestTimeoutMs && settings.requestTimeoutMs + (settings.statementTimeoutMs ?? 0),
      log: { level: ClickHouseLogLevel.OFF },
    });

    const queryId = crypto.randomUUID();
    const sendQuery = async (clickHouseSettings: ClickHouseSettings): Promise<AsyncIterable<Uint8Array>> => {
      const result = await client.exec({
        query: `${sql.trim().replace(/;+$/, "")} \nFORMAT JSONEachRow`,
        query_id: queryId,
        abort_signal: settings.signal,
        clickhouse_settings: clickHouseSettings,
        ignore_error_response: true,
      });
      const status = result.http_status_code ?? 0;
      const headers = result.response_headers;
      const ok = status >= 200 && status < 300 && headers["x-clickhouse-exception-code"] === undefined;
      if (ok && headers["x-clickhouse-query-id"] !== undefined) {
        return result.stream;
      }
      const body = await readErrorBody(result.stream);
      const statusText = `${String(status)} ${http.STATUS_CODES[status] ?? ""}`.trim();
      throw this.toError(body, ok ? INVALID_RESPONSE_ERROR : `The ClickHouse request failed with status ${statusText}`);
    };

    const limits: ClickHouseSettings = {
      cancel_http_readonly_queries_on_client_close: 1,
      output_format_json_quote_64bit_integers: 1,
      output_format_json_quote_decimals: 1,
      http_write_exception_in_output_format: 0,
      ...(settings.statementTimeoutMs
        ? {
            max_execution_time: Math.ceil(settings.statementTimeoutMs / 1000),
          }
        : {}),
      ...(settings.maxRows
        ? {
            limit: String(settings.maxRows),
          }
        : {}),
    };
    let limited = true as boolean;

    try {
      const stream = await sendQuery({ ...limits, readonly: "1" }).catch(async (error: unknown) => {
        if ((error as { code?: string }).code !== READONLY_ERROR) {
          throw error;
        }

        // Read-only users cannot set their mode again
        const mode = await this.getReadonlyMode(client);
        if (mode === 0) {
          throw error;
        }
        limited = mode !== 1;
        return sendQuery(limited ? limits : {});
      });

      return await this.readRows(stream, settings);
    } finally {
      if (!limited) {
        await client.command({ query: `KILL QUERY WHERE query_id = '${queryId}'` }).catch(() => undefined);
      }
      await client.close().catch(() => undefined);
    }
  }

  private async getReadonlyMode(client: ClickHouseClient): Promise<number> {
    const result = await client.query({ query: "SELECT getSetting('readonly') AS readonly", format: "JSONEachRow" });
    const [row] = await result.json<{ readonly: string }>();
    return Number(row?.readonly);
  }

  private async readRows(
    stream: AsyncIterable<Uint8Array>,
    settings: ConnectorQuerySettings,
  ): Promise<Record<string, unknown>[]> {
    const rows: Record<string, unknown>[] = [];
    const decoder = new TextDecoder();

    let text = "";
    let failed = false;
    let bytes = 0;
    try {
      for await (const chunk of stream) {
        bytes += chunk.byteLength;
        if (settings.maxBytes && bytes > settings.maxBytes) {
          throw new ResultTooLargeError(settings.maxBytes);
        }

        text += decoder.decode(chunk, { stream: true });
        if (failed) {
          continue;
        }

        const lines = text.split("\n");
        text = lines.pop() ?? "";
        for (const [index, line] of lines.entries()) {
          try {
            rows.push(
              JSON.parse(line, (_key, value: unknown, context?: { source: string }) => {
                return typeof value === "number" && context && String(value) !== context.source
                  ? context.source
                  : value;
              }) as Record<string, unknown>,
            );
          } catch {
            failed = true;
            text = [...lines.slice(index), text].join("\n");
            break;
          }
          if (rows.length === settings.maxRows) {
            return rows;
          }
        }
      }
    } catch (error) {
      if (!failed) {
        throw error;
      }
    }

    text += decoder.decode();
    if (failed || text.trim()) {
      throw this.toError(text, INVALID_RESPONSE_ERROR);
    }
    return rows;
  }

  private toError(text: string, message: string): Error {
    const error = parseError(text);
    return error instanceof ClickHouseError ? error : new Error(message);
  }
}
