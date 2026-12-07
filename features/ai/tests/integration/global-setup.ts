import { MockLLMChatCompletionsServer } from "./mocks/llm-chat-completions-server";
import { MockMCPServer } from "./mocks/mcp-server";
import { MockOAuthServer } from "./mocks/oauth-server";

const globalSetup = async (): Promise<() => Promise<void>> => {
  const llmServer = new MockLLMChatCompletionsServer({ port: 51235 });
  const mcpServer = new MockMCPServer({ port: 51238 });
  const legacyMcpServer = new MockMCPServer({ port: 51239, modern: false });
  const oauthServer = new MockOAuthServer({ port: 51241 });
  const oauthMcpServer = new MockMCPServer({ port: 51240, authorization: oauthServer });
  const servers = [llmServer, mcpServer, legacyMcpServer, oauthServer, oauthMcpServer];
  await Promise.all(servers.map((server) => server.start()));

  return async () => {
    await Promise.all(servers.map((server) => server.stop()));
  };
};

export default globalSetup;
