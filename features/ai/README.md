# AI

This feature adds a chat where users ask questions and AI agents answer them. Agents are set up in the Studio, where
their builders choose the model each one uses, the tools it can call and who can talk to it.

Each agent answers through an LLM provider, which can be any API compatible with OpenAI Chat Completions,
[Open Responses](https://www.openresponses.org) or Anthropic Messages, and can call the tools of its MCP servers and
skills. Specialist agents answer directly, while triage agents route each request to one of their specialists. With
Connectors enabled, agents can query the SQL connections assigned to them.

An MCP server can use OAuth, as the
[MCP authorization specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
describes. Each user connects it from the chat and agents then call it on their behalf.

## Access

Agents, LLM providers, MCP servers and skills are shared with users, groups or everyone signed in, either as editors,
who can update, delete and share them, or as users, who can use them. Assigning a provider, MCP server, skill or
specialist to an agent requires permission to edit the agent and to use the resource. Once assigned, everyone who can
use the agent uses its provider and specialists through it, while its MCP servers, skills and the resources of other
features only reach the users who can use them.

Administrators and creators create agents, LLM providers, MCP servers and skills. Members use the ones that are shared
with them, and auditors can read all of them. Chats stay private to their user for every role.

## Configuration

`NUXT_AI_QUICK_CHATS` sets the default prompts of the welcome page, separated by `;`, which can be changed in the
Settings.

Authorization servers send users back to the `/api/ai/mcp-servers/callback` URL of `NUXT_ROOT_URL`, which must use HTTPS
unless it is a loopback address. A client registered in advance takes that URL as its redirect URI.

The `ai` section of the [seed configuration](../core/README.md#seed) creates LLM providers, MCP servers, skills and
agents, as `compose.base.yaml` shows. The `tools` field enables tools and assigns resources to an agent, such as
`tools: { ai_connectors: ["sales"] }`. An MCP server with OAuth sets `authType: "oauth"`, plus `oauthClientId`,
`oauthClientSecret` and `oauthIssuer` for a client registered in advance and `oauthResourceIndicator: false` for an
authorization server that rejects the resource parameter.

## Extending

Other features register tool providers with `defineToolProvider()` in the `tools` field of their server feature. AI
registers the `ai_connectors` provider, with its `ai_sql_query` tool, when Connectors is enabled. See
[Optional integrations](../README.md#optional-integrations).

Resource-backed providers expose the resources assigned to the agent that the caller can use. Providers without a
resource are enabled per agent. Both act on behalf of the caller. Provider and tool names use their feature's name.

### Code interpreter

The code interpreter runs JavaScript code in a [QuickJS](https://bellard.org/quickjs/) WASM build with memory and
execution time constraints, in a worker thread that is terminated when the code ends or exceeds them.

The interpreter uses an in-memory virtual file system (VFS). The writable `/workspace` directory holds up to 10 MiB. In
chats, the application saves those files to the database for the session and loads them for later executions. Other
paths are read-only. A Node.js-like `fs` API is available for file operations.

Skills, MCP tools and the tools of other features are exposed as ES modules under `/skills/index.js`,
`/servers/index.js` and `/tools/index.js`.

```js
const { $mySkill } = await import("/skills/index.js");
const { $myTool } = await import("/servers/myServer/index.js");
const { $ai_sql_query } = await import("/tools/index.js");
```

The agent is provided with usage context and can discover the available tools and skills by exploring the VFS, for
example by reading the `SKILL.md` files.
