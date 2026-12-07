import { sql } from "kysely";
import { z } from "zod/v4";

import { AgentResource, LlmProviderResource, McpServerResource, SkillResource } from "#layers/ai/server/lib/resources";
import {
  encryptLlmProviderSecrets,
  encryptMcpServerClientSecret,
  encryptMcpServerHeaders,
} from "#layers/ai/server/lib/secrets";
import { parseSkillParameters } from "#layers/ai/server/lib/skills/validator";
import { collectToolProviders, hasToolResources, listToolResources } from "#layers/ai/server/lib/tools/define";
import { canAgentUseTools, NewAgentSettingsSchema } from "#layers/ai/shared/agent";
import { LlmProviderApiTypeSchema } from "#layers/ai/shared/llm-provider";
import {
  hasOAuthClientIssuer,
  MCP_CLIENT_ISSUER_MESSAGE,
  MCPServerAuthTypeSchema,
  MCPServerOAuthIssuerSchema,
  MCPServerParametersSchema,
} from "#layers/ai/shared/mcp";
import { defineSeed, SeedAccessSchema } from "#layers/core/server/lib/seed";
import { HttpHeadersSchema, HttpUrlSchema } from "#layers/core/shared/http";

const SeedLLMProviderSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(1000).trim().default(""),
  apiUrl: HttpUrlSchema,
  apiType: LlmProviderApiTypeSchema.default("chat-completions"),
  apiKey: z.string().max(1000).trim().default(""),
  headers: HttpHeadersSchema.optional(),
  access: SeedAccessSchema,
});

const SeedMCPServerSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    description: z.string().max(1000).trim().default(""),
    url: HttpUrlSchema,
    headers: HttpHeadersSchema.optional(),
    authType: MCPServerAuthTypeSchema.default("headers"),
    oauthClientId: z.string().max(1000).trim().default(""),
    oauthClientSecret: z.string().max(1000).trim().default(""),
    oauthIssuer: MCPServerOAuthIssuerSchema.default(""),
    oauthResourceIndicator: z.boolean().default(true),
    stateful: z.boolean().default(false),
    access: SeedAccessSchema,
  })
  .extend(MCPServerParametersSchema.shape)
  .refine(hasOAuthClientIssuer, { message: MCP_CLIENT_ISSUER_MESSAGE, path: ["oauthIssuer"] });

const SeedSkillSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(1000).trim().default(""),
  documentation: z.string().max(100000).trim().optional(),
  code: z.string().max(100000).optional(),
  access: SeedAccessSchema,
});

const SeedAgentSchema = NewAgentSettingsSchema.extend({
  llmProvider: z.string().trim().min(1).max(100),
  specialists: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  mcpServers: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  skills: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  tools: z
    .record(z.string().min(1).max(100), z.union([z.literal(true), z.array(z.string().trim().min(1).max(255)).max(100)]))
    .default({}),
  access: SeedAccessSchema,
}).refine((agent) => {
  return canAgentUseTools(agent, Object.values(agent.tools).includes(true));
}, "Only specialist agents can enable the code interpreter or switch on tool providers");

export const aiSeed = defineSeed({
  schema: {
    llmProviders: z.array(SeedLLMProviderSchema).max(1000).default([]),
    mcpServers: z.array(SeedMCPServerSchema).max(1000).default([]),
    skills: z.array(SeedSkillSchema).max(1000).default([]),
    agents: z.array(SeedAgentSchema).max(1000).default([]),
  },
  async run(config, { db, logger, features, grantAccess, defer }) {
    // LLM provider seeds match on name
    const llmProviderIds = new Map<string, string>();
    for (const llmProviderConfig of config.llmProviders) {
      const existing = await db
        .selectFrom("aiLlmProviders")
        .where("name", "=", llmProviderConfig.name)
        .select("id")
        .executeTakeFirst();

      if (existing) {
        logger.info({ name: llmProviderConfig.name }, "LLM provider already exists");
        llmProviderIds.set(llmProviderConfig.name, existing.id);
      } else {
        const llmProvider = await db
          .insertInto("aiLlmProviders")
          .values({
            name: llmProviderConfig.name,
            description: llmProviderConfig.description,
            apiUrl: llmProviderConfig.apiUrl,
            apiType: llmProviderConfig.apiType,
            ...encryptLlmProviderSecrets({
              apiKey: llmProviderConfig.apiKey,
              headers: llmProviderConfig.headers ?? [],
            }),
          })
          .returning(["id", "name"])
          .executeTakeFirstOrThrow();

        logger.info({ llmProviderId: llmProvider.id, name: llmProvider.name }, "LLM provider created");
        llmProviderIds.set(llmProvider.name, llmProvider.id);

        await grantAccess(LlmProviderResource, llmProvider.id, llmProviderConfig.access);
      }
    }

    // MCP server seeds match on name
    const mcpServerIds = new Map<string, string>();
    for (const mcpConfig of config.mcpServers) {
      const existing = await db
        .selectFrom("aiMcpServers")
        .where("name", "=", mcpConfig.name)
        .select("id")
        .executeTakeFirst();

      if (existing) {
        logger.info({ name: mcpConfig.name }, "MCP server already exists");
        mcpServerIds.set(mcpConfig.name, existing.id);
      } else {
        const mcpServer = await db
          .insertInto("aiMcpServers")
          .values({
            name: mcpConfig.name,
            description: mcpConfig.description,
            url: mcpConfig.url,
            headers: encryptMcpServerHeaders(mcpConfig.headers ?? []),
            authType: mcpConfig.authType,
            oauthClientId: mcpConfig.oauthClientId,
            oauthClientSecret: encryptMcpServerClientSecret(mcpConfig.oauthClientSecret),
            oauthIssuer: mcpConfig.oauthIssuer,
            oauthResourceIndicator: mcpConfig.oauthResourceIndicator,
            oauthRegistration: null,
            stateful: mcpConfig.stateful,
            toolCallTimeoutSec: mcpConfig.toolCallTimeoutSec ?? null,
            cachedTools: "[]",
          })
          .returning(["id", "name"])
          .executeTakeFirstOrThrow();

        logger.info({ mcpServerId: mcpServer.id, name: mcpServer.name }, "MCP server created");
        mcpServerIds.set(mcpServer.name, mcpServer.id);

        await grantAccess(McpServerResource, mcpServer.id, mcpConfig.access);
      }
    }

    // Skill seeds match on name
    const skillIds = new Map<string, string>();
    for (const skillConfig of config.skills) {
      const existing = await db
        .selectFrom("aiSkills")
        .where("name", "=", skillConfig.name)
        .select("id")
        .executeTakeFirst();

      if (existing) {
        logger.info({ name: skillConfig.name }, "Skill already exists");
        skillIds.set(skillConfig.name, existing.id);
      } else {
        const jsdocParsed = skillConfig.code ? parseSkillParameters(skillConfig.code) : null;
        const parameters = jsdocParsed?.parameters ?? { type: "object" as const, properties: {} };

        const skill = await db
          .insertInto("aiSkills")
          .values({
            name: skillConfig.name,
            description: skillConfig.description,
            documentation: skillConfig.documentation ?? null,
            parameters: JSON.stringify(parameters),
            code: skillConfig.code ?? null,
          })
          .returning(["id", "name"])
          .executeTakeFirstOrThrow();

        logger.info({ skillId: skill.id, name: skill.name }, "Skill created");
        skillIds.set(skill.name, skill.id);

        await grantAccess(SkillResource, skill.id, skillConfig.access);
      }
    }

    // Agent seeds match on name
    const agentIds = new Map<string, string>();
    const providers = collectToolProviders(features);
    for (const agentConfig of config.agents) {
      const existing = await db
        .selectFrom("aiAgents")
        .where("name", "=", agentConfig.name)
        .select("id")
        .executeTakeFirst();

      if (existing) {
        logger.info({ name: agentConfig.name }, "Agent already exists");
        agentIds.set(agentConfig.name, existing.id);
        continue;
      }

      const llmProviderId = llmProviderIds.get(agentConfig.llmProvider);
      if (!llmProviderId) {
        throw new Error(`LLM provider "${agentConfig.llmProvider}" not found for agent "${agentConfig.name}"`);
      }

      const agent = await db
        .insertInto("aiAgents")
        .values({
          name: agentConfig.name,
          description: agentConfig.description,
          instructions: agentConfig.instructions,
          greetingMessage: agentConfig.greetingMessage,
          priority: agentConfig.priority,
          type: agentConfig.type,
          llmProviderId,
          model: agentConfig.model,
          summaryModel: agentConfig.summaryModel,
          reasoningEffort: agentConfig.reasoningEffort,
          codeInterpreter: agentConfig.codeInterpreter,
          showToolCalls: agentConfig.showToolCalls,
          streaming: agentConfig.streaming,
          temperature: agentConfig.temperature ?? null,
          maxTokens: agentConfig.maxTokens ?? null,
          topP: agentConfig.topP ?? null,
          frequencyPenalty: agentConfig.frequencyPenalty ?? null,
          presencePenalty: agentConfig.presencePenalty ?? null,
          maxIterations: agentConfig.maxIterations ?? null,
          timeoutSec: agentConfig.timeoutSec ?? null,
          maxContextChars: agentConfig.maxContextChars ?? null,
          maxToolResponseChars: agentConfig.maxToolResponseChars ?? null,
          maxToolPartsChars: agentConfig.maxToolPartsChars ?? null,
        })
        .returning(["id", "name", "type"])
        .executeTakeFirstOrThrow();

      logger.info({ agentId: agent.id, name: agent.name, type: agent.type }, "Agent created");
      agentIds.set(agent.name, agent.id);

      for (const mcpName of agentConfig.mcpServers) {
        const mcpServerId = mcpServerIds.get(mcpName);
        if (!mcpServerId) {
          throw new Error(`MCP server "${mcpName}" not found for agent "${agentConfig.name}"`);
        }
        await db
          .insertInto("aiAgentMcpServers")
          .values({ agentId: agent.id, mcpServerId })
          .onConflict((oc) => oc.doNothing())
          .execute();
        logger.info({ agentId: agent.id, mcpServerId }, "MCP server assigned to agent");
      }

      for (const skillName of agentConfig.skills) {
        const skillId = skillIds.get(skillName);
        if (!skillId) {
          throw new Error(`Skill "${skillName}" not found for agent "${agentConfig.name}"`);
        }
        await db
          .insertInto("aiAgentSkills")
          .values({ agentId: agent.id, skillId })
          .onConflict((oc) => oc.doNothing())
          .execute();
        logger.info({ agentId: agent.id, skillId }, "Skill assigned to agent");
      }

      await grantAccess(AgentResource, agent.id, agentConfig.access);

      if (agentConfig.type === "triage") {
        defer(async () => {
          for (const specialistName of agentConfig.specialists) {
            const specialistId = agentIds.get(specialistName);
            if (!specialistId) {
              throw new Error(`Specialist agent "${specialistName}" not found for triage "${agentConfig.name}"`);
            }
            await db
              .insertInto("aiTriageSpecialists")
              .values({ triageAgentId: agent.id, specialistAgentId: specialistId })
              .onConflict((oc) => oc.doNothing())
              .execute();
            logger.info(
              { triageAgentId: agent.id, specialistAgentId: specialistId },
              "Specialist assigned to triage agent",
            );
          }
        });
      }

      defer(async () => {
        for (const [providerName, resourceNames] of Object.entries(agentConfig.tools)) {
          const provider = providers.find((candidate) => candidate.name === providerName);
          if (!provider) {
            throw new Error(`Tool provider "${providerName}" not found for agent "${agentConfig.name}"`);
          }

          if (resourceNames === true) {
            if (hasToolResources(provider)) {
              throw new Error(
                `Tool provider "${providerName}" of agent "${agentConfig.name}" needs the names of its resources`,
              );
            }
            await db
              .updateTable("aiAgents")
              .set({ toolProviders: sql<string[]>`array_append(tool_providers, ${providerName}::VARCHAR)` })
              .where("id", "=", agent.id)
              .where(sql<boolean>`NOT (${providerName} = ANY(tool_providers))`)
              .execute();
            logger.info({ agentId: agent.id, toolProvider: providerName }, "Tool provider switched on for agent");
            continue;
          }
          if (!hasToolResources(provider)) {
            throw new Error(
              `Tool provider "${providerName}" of agent "${agentConfig.name}" has no resources to assign`,
            );
          }

          const resources = await listToolResources(db, provider, { names: resourceNames });
          for (const resourceName of resourceNames) {
            const resource = resources.find((candidate) => candidate.name === resourceName);
            if (!resource) {
              throw new Error(
                `Resource "${resourceName}" of "${providerName}" not found for agent "${agentConfig.name}"`,
              );
            }
            await db
              .insertInto("aiAgentToolResources")
              .values({ agentId: agent.id, resourceType: provider.resource.type, resourceId: resource.id })
              .onConflict((oc) => oc.doNothing())
              .execute();
            logger.info(
              { agentId: agent.id, toolProvider: providerName, resourceId: resource.id },
              "Tool resource assigned to agent",
            );
          }
        }
      });
    }
  },
});
