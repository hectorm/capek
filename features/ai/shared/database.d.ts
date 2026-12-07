import type {
  AgentAccessTable,
  AgentCodeExecutionsTable,
  AgentExecutionsTable,
  AgentMcpServersTable,
  AgentSkillsTable,
  AgentsTable,
  AgentToolCallsTable,
  AgentToolResourcesTable,
  ChatMessagesTable,
  ChatSessionsTable,
  ChatSessionVfsTable,
  ChatTablesTable,
  LlmProviderAccessTable,
  LlmProvidersTable,
  McpServerAccessTable,
  McpServersTable,
  McpServerTokensTable,
  SkillAccessTable,
  SkillsTable,
  TriageSpecialistsTable,
} from "#layers/ai/shared/schema";

declare module "#layers/core/shared/schema" {
  interface Database {
    aiChatSessions: ChatSessionsTable;
    aiChatMessages: ChatMessagesTable;
    aiChatSessionVfs: ChatSessionVfsTable;
    aiChatTables: ChatTablesTable;
    aiLlmProviders: LlmProvidersTable;
    aiLlmProviderAccess: LlmProviderAccessTable;
    aiMcpServers: McpServersTable;
    aiMcpServerAccess: McpServerAccessTable;
    aiMcpServerTokens: McpServerTokensTable;
    aiSkills: SkillsTable;
    aiSkillAccess: SkillAccessTable;
    aiAgents: AgentsTable;
    aiAgentAccess: AgentAccessTable;
    aiAgentMcpServers: AgentMcpServersTable;
    aiAgentSkills: AgentSkillsTable;
    aiAgentToolResources: AgentToolResourcesTable;
    aiTriageSpecialists: TriageSpecialistsTable;
    aiAgentExecutions: AgentExecutionsTable;
    aiAgentCodeExecutions: AgentCodeExecutionsTable;
    aiAgentToolCalls: AgentToolCallsTable;
  }
}
