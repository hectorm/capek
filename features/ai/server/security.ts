import type { SecurityDefinition } from "#layers/core/server/lib/database/security";
import {
  AgentExecutionResource,
  AgentResource,
  ChatResource,
  LlmProviderResource,
  McpServerResource,
  SkillResource,
} from "#layers/ai/server/lib/resources";
import {
  actionAccess,
  hasAccess,
  isOwner,
  protectTable,
  resourceAccess,
  scopedSelectPolicy,
  sharedResourcePolicies,
} from "#layers/core/server/lib/database/security";

const OWN_SESSION = "ai_chat_sessions.user_id = (SELECT security.user_id())";
const OWN_EXECUTION = "ai_agent_executions.user_id = (SELECT security.user_id())";

// Users only change the messages that they wrote
const OWN_USER_MESSAGE = `(
  ai_chat_messages.role = 'user'
  AND ${isOwner(ChatResource, "ai_chat_messages.session_id")}
)`;

// The permission to create chats stands for running an agent
const CAN_RUN_AGENTS = "(SELECT security.can_any(ARRAY['ai_chat:create']))";

// The server keeps the executions of the user up to date
const CAN_UPDATE_EXECUTION = `(
  ${actionAccess(AgentExecutionResource.type, "update", OWN_EXECUTION)}
  OR (${OWN_EXECUTION} AND (SELECT security.is_trusted_write()))
)`;

// Users only keep their own tokens while they can use MCP servers
const OWN_TOKEN = `(
  ai_mcp_server_tokens.user_id = (SELECT security.user_id())
  AND (SELECT security.can_any(ARRAY['ai_mcp_server:use:all', 'ai_mcp_server:use:own']))
)`;

// Users only store tokens for the MCP servers that they can use
const CAN_WRITE_TOKEN = `(
  ai_mcp_server_tokens.user_id = (SELECT security.user_id())
  AND ${resourceAccess(McpServerResource, "use", "ai_mcp_server_tokens.mcp_server_id")}
)`;

const CAN_WRITE_CHAT_FILES = actionAccess(
  ChatResource.type,
  "update",
  isOwner(ChatResource, "ai_chat_session_vfs.session_id"),
);

const chatSelectPolicies = (table: string, own: string): string[] => [
  `
    CREATE POLICY ${table}_select ON public.${table}
      FOR SELECT
      USING (
        (SELECT security.can_any(ARRAY['ai_chat:read:all', 'ai_chat:list:all']))
        OR ((SELECT security.can_any(ARRAY['ai_chat:read:own', 'ai_chat:list:own'])) AND ${own})
      );
  `,
  scopedSelectPolicy(table, ChatResource.type, own),
];

export const aiSecurity: SecurityDefinition = {
  ownedResources: [ChatResource, AgentExecutionResource],
  sharedResources: [AgentResource, LlmProviderResource, McpServerResource, SkillResource],
  statements: () => [
    // Function that lets an agent keep a linked resource without giving other agents access to it
    `
      CREATE FUNCTION security.ai_agent_has_linked_resource(agent_id UUID, resource_type TEXT, resource_id UUID)
      RETURNS BOOLEAN
      LANGUAGE SQL
      STABLE
      SET search_path = pg_catalog, public
      AS $$
        SELECT CASE resource_type
            WHEN 'ai_llm_provider' THEN EXISTS (
              SELECT 1 FROM public.ai_agents
              WHERE ai_agents.id = agent_id
                AND ai_agents.llm_provider_id = resource_id
            )
            ELSE FALSE
          END;
      $$;
    `,

    // Function that lets a chat session keep an agent that its user may no longer have access to
    `
      CREATE FUNCTION security.ai_chat_session_has_agent(session_id UUID, session_agent_id UUID)
      RETURNS BOOLEAN
      LANGUAGE SQL
      STABLE
      SET search_path = pg_catalog, public
      AS $$
        SELECT EXISTS (
          SELECT 1 FROM public.ai_chat_sessions
          WHERE ai_chat_sessions.id = session_id
            AND ai_chat_sessions.agent_id = session_agent_id
        );
      $$;
    `,

    // Chat Sessions
    ...protectTable("ai_chat_sessions"),
    ...chatSelectPolicies("ai_chat_sessions", OWN_SESSION),
    `
      CREATE POLICY ai_chat_sessions_insert ON public.ai_chat_sessions
        FOR INSERT
        WITH CHECK (
          ${OWN_SESSION}
          AND (SELECT security.can_any(ARRAY['ai_chat:create']))
          -- Requires use permission on the agent being attached
          AND (
            agent_id IS NULL
            OR ${resourceAccess(AgentResource, "use", "ai_chat_sessions.agent_id")}
          )
        );
    `,
    `
      CREATE POLICY ai_chat_sessions_update ON public.ai_chat_sessions
        FOR UPDATE
        USING ${actionAccess(ChatResource.type, "update", OWN_SESSION)}
        WITH CHECK (
          ${actionAccess(ChatResource.type, "update", OWN_SESSION)}
          -- Requires use permission on the agent being attached
          AND (
            agent_id IS NULL
            OR ${resourceAccess(AgentResource, "use", "ai_chat_sessions.agent_id")}
            OR security.ai_chat_session_has_agent(id, agent_id)
          )
        );
    `,
    `
      CREATE POLICY ai_chat_sessions_delete ON public.ai_chat_sessions
        FOR DELETE
        USING ${actionAccess(ChatResource.type, "delete", OWN_SESSION)};
    `,

    // Chat Messages
    ...protectTable("ai_chat_messages"),
    ...chatSelectPolicies("ai_chat_messages", isOwner(ChatResource, "ai_chat_messages.session_id")),
    `
      CREATE POLICY ai_chat_messages_insert ON public.ai_chat_messages
        FOR INSERT
        WITH CHECK (
          (SELECT security.can_any(ARRAY['ai_chat:create']))
          AND ${isOwner(ChatResource, "ai_chat_messages.session_id")}
          -- Users author only 'user' turns, server-authored roles need a trusted-write transaction
          AND (role = 'user' OR (role IN ('assistant', 'app', 'system', 'tool') AND (SELECT security.is_trusted_write())))
        );
    `,
    `
      CREATE POLICY ai_chat_messages_update ON public.ai_chat_messages
        FOR UPDATE
        USING ${actionAccess(ChatResource.type, "update", OWN_USER_MESSAGE)}
        WITH CHECK ${actionAccess(ChatResource.type, "update", OWN_USER_MESSAGE)};
    `,
    `
      CREATE POLICY ai_chat_messages_delete ON public.ai_chat_messages
        FOR DELETE
        USING ${actionAccess(ChatResource.type, "delete", isOwner(ChatResource, "ai_chat_messages.session_id"))};
    `,

    // Chat Session VFS
    ...protectTable("ai_chat_session_vfs"),
    ...chatSelectPolicies("ai_chat_session_vfs", isOwner(ChatResource, "ai_chat_session_vfs.session_id")),
    // Writing the files of a chat counts as an update of the chat
    `
      CREATE POLICY ai_chat_session_vfs_insert ON public.ai_chat_session_vfs
        FOR INSERT
        WITH CHECK ${CAN_WRITE_CHAT_FILES};
    `,
    `
      CREATE POLICY ai_chat_session_vfs_update ON public.ai_chat_session_vfs
        FOR UPDATE
        USING ${CAN_WRITE_CHAT_FILES}
        WITH CHECK ${CAN_WRITE_CHAT_FILES};
    `,
    `
      CREATE POLICY ai_chat_session_vfs_delete ON public.ai_chat_session_vfs
        FOR DELETE
        USING ${CAN_WRITE_CHAT_FILES};
    `,

    // Chat Tables
    ...protectTable("ai_chat_tables"),
    ...chatSelectPolicies("ai_chat_tables", isOwner(ChatResource, "ai_chat_tables.session_id")),
    `
      CREATE POLICY ai_chat_tables_insert ON public.ai_chat_tables
        FOR INSERT
        WITH CHECK (
          (SELECT security.can_any(ARRAY['ai_chat:create']))
          AND ${isOwner(ChatResource, "ai_chat_tables.session_id")}
          AND (SELECT security.is_trusted_write())
        );
    `,
    `
      CREATE POLICY ai_chat_tables_update ON public.ai_chat_tables
        FOR UPDATE
        USING (${isOwner(ChatResource, "ai_chat_tables.session_id")} AND (SELECT security.is_trusted_write()))
        WITH CHECK (${isOwner(ChatResource, "ai_chat_tables.session_id")} AND (SELECT security.is_trusted_write()));
    `,
    `
      CREATE POLICY ai_chat_tables_delete ON public.ai_chat_tables
        FOR DELETE
        USING (
          ai_chat_tables.message_id IS NULL
          AND ${isOwner(ChatResource, "ai_chat_tables.session_id")}
          AND (SELECT security.is_trusted_write())
        );
    `,

    // LLM Providers
    ...sharedResourcePolicies(LlmProviderResource),

    // MCP Servers
    ...sharedResourcePolicies(McpServerResource),

    // MCP Server Tokens
    ...protectTable("ai_mcp_server_tokens"),
    `
      CREATE POLICY ai_mcp_server_tokens_select ON public.ai_mcp_server_tokens
        FOR SELECT
        USING ${OWN_TOKEN};
    `,
    `
      CREATE POLICY ai_mcp_server_tokens_insert ON public.ai_mcp_server_tokens
        FOR INSERT
        WITH CHECK ${CAN_WRITE_TOKEN};
    `,
    `
      CREATE POLICY ai_mcp_server_tokens_update ON public.ai_mcp_server_tokens
        FOR UPDATE
        USING ${CAN_WRITE_TOKEN}
        WITH CHECK ${CAN_WRITE_TOKEN};
    `,
    `
      CREATE POLICY ai_mcp_server_tokens_delete ON public.ai_mcp_server_tokens
        FOR DELETE
        USING ${OWN_TOKEN};
    `,

    // Skills
    ...sharedResourcePolicies(SkillResource),

    // Agents
    ...sharedResourcePolicies(AgentResource, {
      // Requires use permission on the LLM provider being assigned
      insertCheck: `
        llm_provider_id IS NULL
        OR ${resourceAccess(LlmProviderResource, "use", "ai_agents.llm_provider_id")}
      `,
      // Requires use permission on the LLM provider being assigned
      updateCheck: `
        llm_provider_id IS NULL
        OR (SELECT security.can_any(ARRAY['ai_llm_provider:use:all']))
        OR (
          (SELECT security.can_any(ARRAY['ai_llm_provider:use:own']))
          AND (
            ${hasAccess(LlmProviderResource, "ai_agents.llm_provider_id")}
            OR security.ai_agent_has_linked_resource(id, 'ai_llm_provider', llm_provider_id)
          )
        )
      `,
    }),

    // Agent MCP Servers
    ...protectTable("ai_agent_mcp_servers"),
    `
      CREATE POLICY ai_agent_mcp_servers_select ON public.ai_agent_mcp_servers
        FOR SELECT
        USING (
          (SELECT security.can_any(ARRAY['ai_agent:read:all', 'ai_agent:update:all', 'ai_agent:use:all']))
          OR (
            (SELECT security.can_any(ARRAY['ai_agent:read:own', 'ai_agent:update:own', 'ai_agent:use:own']))
            AND ${hasAccess(AgentResource, "ai_agent_mcp_servers.agent_id")}
          )
        );
    `,
    `
      CREATE POLICY ai_agent_mcp_servers_insert ON public.ai_agent_mcp_servers
        FOR INSERT
        WITH CHECK (
          -- Requires update permission on the agent
          ${resourceAccess(AgentResource, "update", "ai_agent_mcp_servers.agent_id")}
          -- Requires use permission on the MCP server being assigned
          AND ${resourceAccess(McpServerResource, "use", "ai_agent_mcp_servers.mcp_server_id")}
        );
    `,
    `
      CREATE POLICY ai_agent_mcp_servers_delete ON public.ai_agent_mcp_servers
        FOR DELETE
        USING ${resourceAccess(AgentResource, "update", "ai_agent_mcp_servers.agent_id")};
    `,

    // Agent Skills
    ...protectTable("ai_agent_skills"),
    `
      CREATE POLICY ai_agent_skills_select ON public.ai_agent_skills
        FOR SELECT
        USING (
          (SELECT security.can_any(ARRAY['ai_agent:read:all', 'ai_agent:update:all', 'ai_agent:use:all']))
          OR (
            (SELECT security.can_any(ARRAY['ai_agent:read:own', 'ai_agent:update:own', 'ai_agent:use:own']))
            AND ${hasAccess(AgentResource, "ai_agent_skills.agent_id")}
          )
        );
    `,
    `
      CREATE POLICY ai_agent_skills_insert ON public.ai_agent_skills
        FOR INSERT
        WITH CHECK (
          -- Requires update permission on the agent
          ${resourceAccess(AgentResource, "update", "ai_agent_skills.agent_id")}
          -- Requires use permission on the skill being assigned
          AND ${resourceAccess(SkillResource, "use", "ai_agent_skills.skill_id")}
        );
    `,
    `
      CREATE POLICY ai_agent_skills_delete ON public.ai_agent_skills
        FOR DELETE
        USING ${resourceAccess(AgentResource, "update", "ai_agent_skills.agent_id")};
    `,

    // Agent Tool Resources
    ...protectTable("ai_agent_tool_resources"),
    `
      CREATE POLICY ai_agent_tool_resources_select ON public.ai_agent_tool_resources
        FOR SELECT
        USING (
          (SELECT security.can_any(ARRAY['ai_agent:read:all', 'ai_agent:update:all', 'ai_agent:use:all']))
          OR (
            (SELECT security.can_any(ARRAY['ai_agent:read:own', 'ai_agent:update:own', 'ai_agent:use:own']))
            AND ${hasAccess(AgentResource, "ai_agent_tool_resources.agent_id")}
          )
        );
    `,
    `
      CREATE POLICY ai_agent_tool_resources_insert ON public.ai_agent_tool_resources
        FOR INSERT
        WITH CHECK (
          -- Requires update permission on the agent
          ${resourceAccess(AgentResource, "update", "ai_agent_tool_resources.agent_id")}
          -- Requires use permission on the resource being assigned
          AND (
            (SELECT security.can_any(ARRAY[resource_type || ':use:all']))
            OR ((SELECT security.can_any(ARRAY[resource_type || ':use:own'])) AND security.has_access(resource_type, resource_id))
          )
        );
    `,
    `
      CREATE POLICY ai_agent_tool_resources_delete ON public.ai_agent_tool_resources
        FOR DELETE
        USING ${resourceAccess(AgentResource, "update", "ai_agent_tool_resources.agent_id")};
    `,

    // Triage Specialists
    ...protectTable("ai_triage_specialists"),
    `
      CREATE POLICY ai_triage_specialists_select ON public.ai_triage_specialists
        FOR SELECT
        USING (
          (SELECT security.can_any(ARRAY['ai_agent:read:all', 'ai_agent:update:all', 'ai_agent:use:all']))
          OR (
            (SELECT security.can_any(ARRAY['ai_agent:read:own', 'ai_agent:update:own', 'ai_agent:use:own']))
            AND ${hasAccess(AgentResource, "ai_triage_specialists.triage_agent_id")}
          )
        );
    `,
    `
      CREATE POLICY ai_triage_specialists_insert ON public.ai_triage_specialists
        FOR INSERT
        WITH CHECK (
          -- Requires update permission on the triage agent
          ${resourceAccess(AgentResource, "update", "ai_triage_specialists.triage_agent_id")}
          -- Requires use permission on the specialist agent being assigned
          AND ${resourceAccess(AgentResource, "use", "ai_triage_specialists.specialist_agent_id")}
        );
    `,
    `
      CREATE POLICY ai_triage_specialists_delete ON public.ai_triage_specialists
        FOR DELETE
        USING ${resourceAccess(AgentResource, "update", "ai_triage_specialists.triage_agent_id")};
    `,

    // Agent Executions
    ...protectTable("ai_agent_executions"),
    `
      CREATE POLICY ai_agent_executions_select ON public.ai_agent_executions
        FOR SELECT
        USING (
          (SELECT security.can_any(ARRAY['ai_agent_execution:read:all', 'ai_agent_execution:list:all']))
          OR (${OWN_EXECUTION} AND (SELECT security.can_any(ARRAY['ai_agent_execution:read:own', 'ai_agent_execution:list:own'])))
        );
    `,
    `
      CREATE POLICY ai_agent_executions_insert ON public.ai_agent_executions
        FOR INSERT
        WITH CHECK (
          ${OWN_EXECUTION}
          AND ${CAN_RUN_AGENTS}
          -- Requires use permission on the agent being executed
          AND ${resourceAccess(AgentResource, "use", "ai_agent_executions.agent_id")}
          -- Requires ownership of the chat session
          AND (session_id IS NULL OR ${isOwner(ChatResource, "ai_agent_executions.session_id")})
        );
    `,
    `
      CREATE POLICY ai_agent_executions_update ON public.ai_agent_executions
        FOR UPDATE
        USING ${CAN_UPDATE_EXECUTION}
        WITH CHECK ${CAN_UPDATE_EXECUTION};
    `,

    // Agent Code Executions
    ...protectTable("ai_agent_code_executions"),
    `
      CREATE POLICY ai_agent_code_executions_select ON public.ai_agent_code_executions
        FOR SELECT
        USING (
          (SELECT security.can_any(ARRAY['ai_agent_execution:list:all', 'ai_agent_execution:read:all']))
          OR ((SELECT security.can_any(ARRAY['ai_agent_execution:list:own', 'ai_agent_execution:read:own'])) AND ${isOwner(AgentExecutionResource, "ai_agent_code_executions.execution_id")})
        );
    `,
    `
      CREATE POLICY ai_agent_code_executions_insert ON public.ai_agent_code_executions
        FOR INSERT
        WITH CHECK (
          ${CAN_RUN_AGENTS} AND ${isOwner(AgentExecutionResource, "ai_agent_code_executions.execution_id")}
        );
    `,
    `
      CREATE POLICY ai_agent_code_executions_update ON public.ai_agent_code_executions
        FOR UPDATE
        USING ${actionAccess(AgentExecutionResource.type, "update", isOwner(AgentExecutionResource, "ai_agent_code_executions.execution_id"))}
        WITH CHECK ${actionAccess(AgentExecutionResource.type, "update", isOwner(AgentExecutionResource, "ai_agent_code_executions.execution_id"))};
    `,

    // Agent Tool Calls
    ...protectTable("ai_agent_tool_calls"),
    `
      CREATE POLICY ai_agent_tool_calls_select ON public.ai_agent_tool_calls
        FOR SELECT
        USING (
          (SELECT security.can_any(ARRAY['ai_agent_execution:list:all', 'ai_agent_execution:read:all']))
          OR ((SELECT security.can_any(ARRAY['ai_agent_execution:list:own', 'ai_agent_execution:read:own'])) AND ${isOwner(AgentExecutionResource, "ai_agent_tool_calls.execution_id")})
        );
    `,
    `
      CREATE POLICY ai_agent_tool_calls_insert ON public.ai_agent_tool_calls
        FOR INSERT
        WITH CHECK (
          ${CAN_RUN_AGENTS} AND ${isOwner(AgentExecutionResource, "ai_agent_tool_calls.execution_id")}
        );
    `,
    `
      CREATE POLICY ai_agent_tool_calls_update ON public.ai_agent_tool_calls
        FOR UPDATE
        USING ${actionAccess(AgentExecutionResource.type, "update", isOwner(AgentExecutionResource, "ai_agent_tool_calls.execution_id"))}
        WITH CHECK ${actionAccess(AgentExecutionResource.type, "update", isOwner(AgentExecutionResource, "ai_agent_tool_calls.execution_id"))};
    `,
  ],
};
