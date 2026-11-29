import crypto from "node:crypto";

import type { Kysely } from "kysely";
import { TRPCError } from "@trpc/server";
import { sql } from "kysely";
import { z } from "zod/v4";

import type { FeatureToolProvider, ResourceToolProvider } from "#layers/ai/server/lib/tools/define";
import type { Database } from "#layers/core/shared/schema";
import { LlmClient } from "#layers/ai/server/lib/llm/client";
import { AgentResource, LlmProviderResource } from "#layers/ai/server/lib/resources";
import { decryptLlmProviderSecrets } from "#layers/ai/server/lib/secrets";
import { getToolProviders, syncAgentToolResources } from "#layers/ai/server/lib/tools";
import { hasToolResources, listToolResources } from "#layers/ai/server/lib/tools/define";
import {
  AgentExecutorParametersSchema,
  AgentSettingsSchema,
  canAgentUseTools,
  NewAgentSettingsSchema,
} from "#layers/ai/shared/agent";
import { AiPermissions } from "#layers/ai/shared/rbac";
import { grantResourceAccess, resourceAccessFilter, usableResourceIds } from "#layers/core/server/lib/authz/resources";
import { useDb, withResourceTransaction, withUserTransaction } from "#layers/core/server/lib/database";
import { isForeignKeyViolation, isRLSViolation, isUniqueViolation } from "#layers/core/server/lib/database/errors";
import { syncLinks } from "#layers/core/server/lib/database/links";
import {
  ListPageSizeSchema,
  PageCursorSchema,
  paginate,
  SearchTermsSchema,
  SuggestionLimitSchema,
} from "#layers/core/server/lib/database/pagination";
import {
  ResourceAccessSchema,
  sharedResourceAccessProcedures,
  syncSharedResourceAccess,
} from "#layers/core/server/trpc/access";
import { authorizedProcedure, createTRPCRouter } from "#layers/core/server/trpc/init";

// Only providers without assignable resources use an agent-level switch
const checkSwitchableToolProviders = (names: readonly string[]): void => {
  const switchable = getToolProviders()
    .filter((provider) => !hasToolResources(provider))
    .map((provider) => provider.name);
  const unknown = names.find((name) => !switchable.includes(name));
  if (unknown !== undefined) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Tool provider "${unknown}" cannot be switched on`,
    });
  }
};

const requireResourceToolProvider = (name: string): FeatureToolProvider & ResourceToolProvider => {
  const provider = getToolProviders().find((candidate) => candidate.name === name);
  if (!provider || !hasToolResources(provider)) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Tool provider not found",
    });
  }
  return provider;
};

const ToolProvidersSchema = z.array(z.string().min(1).max(100)).max(100);

const AgentAssignmentsSchema = z.object({
  mcpServerIds: z.array(z.uuid()).max(100).optional(),
  skillIds: z.array(z.uuid()).max(100).optional(),
  toolResources: z.record(z.string().min(1).max(100), z.array(z.uuid()).max(100)).optional(),
  specialistIds: z.array(z.uuid()).max(100).optional(),
  access: ResourceAccessSchema.optional(),
});

const checkSpecialists = async (
  trx: Kysely<Database>,
  agent: { id: string; type: string },
  specialistIds: readonly string[],
): Promise<void> => {
  if (agent.type !== "triage") {
    if (specialistIds.length > 0) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Only triage agents can have specialists assigned",
      });
    }
    return;
  }

  const current = await trx
    .selectFrom("aiTriageSpecialists")
    .select("specialistAgentId")
    .where("triageAgentId", "=", agent.id)
    .execute();
  const newIds = [...new Set(specialistIds)].filter((id) => !current.some((c) => c.specialistAgentId === id));
  if (newIds.length === 0) {
    return;
  }

  const validCount = await trx
    .selectFrom("aiAgents")
    .select((eb) => eb.fn.countAll().as("count"))
    .where("id", "in", newIds)
    .where("type", "=", "specialist")
    .executeTakeFirstOrThrow();
  if (Number(validCount.count) !== newIds.length) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Some agents are not specialist type or do not exist",
    });
  }
};

const checkToolResources = async (
  trx: Kysely<Database>,
  agentId: string,
  provider: ResourceToolProvider,
  resourceIds: readonly string[],
): Promise<void> => {
  // A provider without its own listing accepts every resource of its type
  if (!provider.listResources || resourceIds.length === 0) {
    return;
  }

  const current = await trx
    .selectFrom("aiAgentToolResources")
    .select("resourceId")
    .where("agentId", "=", agentId)
    .where("resourceType", "=", provider.resource.type)
    .execute();
  const assigned = new Set(current.map((c) => c.resourceId));
  const newIds = [...new Set(resourceIds.map((id) => id.toLowerCase()))].filter((id) => !assigned.has(id));
  if (newIds.length === 0) {
    return;
  }

  const available = await provider.listResources(trx, { ids: newIds });
  if (available.length !== newIds.length) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "One or more tool resources are unavailable",
    });
  }
};

const syncAgentAssignments = async (
  trx: Kysely<Database>,
  agent: { id: string; type: string },
  { mcpServerIds, skillIds, toolResources, specialistIds, access }: z.infer<typeof AgentAssignmentsSchema>,
): Promise<void> => {
  const agentId = agent.id;
  if (mcpServerIds) {
    await syncLinks(trx, "ai_agent_mcp_servers", { agent_id: agentId }, "mcp_server_id", mcpServerIds);
  }
  if (skillIds) {
    await syncLinks(trx, "ai_agent_skills", { agent_id: agentId }, "skill_id", skillIds);
  }
  for (const [providerName, resourceIds] of Object.entries(toolResources ?? {})) {
    const provider = requireResourceToolProvider(providerName);
    await checkToolResources(trx, agentId, provider, resourceIds);
    await syncAgentToolResources(trx, agentId, provider, resourceIds);
  }
  if (specialistIds) {
    await checkSpecialists(trx, agent, specialistIds);
    await syncLinks(trx, "ai_triage_specialists", { triage_agent_id: agentId }, "specialist_agent_id", specialistIds);
  }
  await syncSharedResourceAccess(trx, AgentResource, agentId, access, "agent");
};

export const agentRouter = createTRPCRouter({
  read: authorizedProcedure([AiPermissions.AgentReadAll, AiPermissions.AgentReadOwn])
    .input(z.object({ id: z.uuid() }))
    .query(async ({ ctx, input }) => {
      const agent = await withResourceTransaction(ctx.user, AgentResource.type, "read", (trx) => {
        return trx
          .selectFrom("aiAgents")
          .select([
            "id",
            "name",
            "description",
            "instructions",
            "greetingMessage",
            "priority",
            "type",
            "llmProviderId",
            "model",
            "summaryModel",
            "reasoningEffort",
            "codeInterpreter",
            "showToolCalls",
            "toolProviders",
            "streaming",
            "temperature",
            "maxTokens",
            "topP",
            "frequencyPenalty",
            "presencePenalty",
            "maxIterations",
            "timeoutSec",
            "maxContextChars",
            "maxToolResponseChars",
            "maxToolPartsChars",
          ])
          .where("id", "=", input.id)
          .executeTakeFirst();
      });

      if (!agent) {
        ctx.logger.warn({ agentId: input.id }, "Agent not found");
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Agent not found",
        });
      }

      let llmProviderName: string | null = null;
      if (agent.llmProviderId) {
        // The agent access check permits this system lookup of the linked provider name
        // eslint-disable-next-line no-restricted-syntax
        const db = await useDb();
        const llmProvider = await db
          .selectFrom("aiLlmProviders")
          .select("name")
          .where("id", "=", agent.llmProviderId)
          .executeTakeFirst();
        llmProviderName = llmProvider?.name ?? null;
      }

      ctx.logger.debug({ agentId: input.id }, "Agent retrieved");
      return { ...agent, llmProviderName };
    }),

  search: authorizedProcedure([AiPermissions.AgentListAll, AiPermissions.AgentListOwn])
    .input(
      z.object({
        type: z.enum(["triage", "specialist"]).optional(),
        search: SearchTermsSchema,
        searchBy: z.enum(["name", "description", "type", "model"]).default("name"),
        order: z.enum(["asc", "desc"]).default("asc"),
        orderBy: z.enum(["name", "description", "type", "model", "priority"]).default("name"),
        limit: ListPageSizeSchema,
        cursor: PageCursorSchema.nullish(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { cursor, limit, searchBy, search, orderBy, order, type } = input;

      return withResourceTransaction(ctx.user, AgentResource.type, "list", async (trx) => {
        let query = trx
          .selectFrom("aiAgents")
          .select([
            "aiAgents.id",
            "aiAgents.name",
            "aiAgents.description",
            "aiAgents.type",
            "aiAgents.model",
            "aiAgents.priority",
          ]);

        if (type) {
          query = query.where("aiAgents.type", "=", type);
        }

        if (search.length > 0) {
          query = query.where((eb) => eb.or(search.map((v) => eb(`aiAgents.${searchBy}`, "ilike", `%${v}%`))));
        }

        const { rows: agents, nextCursor } = await paginate(query, {
          table: "aiAgents",
          orderBy,
          order,
          limit,
          cursor,
        });

        ctx.logger.debug("Agent list retrieved");
        return { agents, nextCursor };
      });
    }),

  create: authorizedProcedure([AiPermissions.AgentCreate])
    .input(
      NewAgentSettingsSchema.extend({
        llmProviderId: z.uuid().nullish(),
        toolProviders: ToolProvidersSchema.default([]),
        ...AgentAssignmentsSchema.shape,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const allowTools = canAgentUseTools(input, input.toolProviders.length > 0);
      const toolProviders = allowTools ? [...new Set(input.toolProviders)] : [];
      checkSwitchableToolProviders(toolProviders);

      const agent = await withUserTransaction(ctx.user, async (trx) => {
        try {
          const agentId = crypto.randomUUID();

          await trx
            .insertInto("aiAgents")
            .values({
              id: agentId,
              name: input.name,
              description: input.description,
              instructions: input.instructions,
              greetingMessage: input.greetingMessage,
              priority: input.priority,
              type: input.type,
              llmProviderId: input.llmProviderId ?? null,
              model: input.model,
              summaryModel: input.summaryModel,
              reasoningEffort: input.reasoningEffort,
              codeInterpreter: allowTools && input.codeInterpreter,
              showToolCalls: input.showToolCalls,
              toolProviders,
              streaming: input.streaming,
              temperature: input.temperature ?? null,
              maxTokens: input.maxTokens ?? null,
              topP: input.topP ?? null,
              frequencyPenalty: input.frequencyPenalty ?? null,
              presencePenalty: input.presencePenalty ?? null,
              maxIterations: input.maxIterations ?? null,
              timeoutSec: input.timeoutSec ?? null,
              maxContextChars: input.maxContextChars ?? null,
              maxToolResponseChars: input.maxToolResponseChars ?? null,
              maxToolPartsChars: input.maxToolPartsChars ?? null,
            })
            .execute();

          await grantResourceAccess(trx, AgentResource, agentId, [
            { id: ctx.user.id, type: "user", role: "editor" },
            { id: ctx.user.id, type: "user", role: "user" },
          ]);

          const createdAgent = await trx
            .selectFrom("aiAgents")
            .select([
              "id",
              "name",
              "description",
              "instructions",
              "greetingMessage",
              "priority",
              "type",
              "llmProviderId",
              "model",
              "summaryModel",
              "reasoningEffort",
              "codeInterpreter",
              "showToolCalls",
              "toolProviders",
              "streaming",
              "temperature",
              "maxTokens",
              "topP",
              "frequencyPenalty",
              "presencePenalty",
              "maxIterations",
              "timeoutSec",
              "maxContextChars",
              "maxToolResponseChars",
              "maxToolPartsChars",
            ])
            .where("id", "=", agentId)
            .executeTakeFirstOrThrow();

          await syncAgentAssignments(trx, createdAgent, input);

          ctx.logger.info({ agentId }, "Agent created");
          return createdAgent;
        } catch (error) {
          if (isRLSViolation(error)) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: "You don't have permission to use this LLM provider or what the agent is assigned",
            });
          }
          if (isForeignKeyViolation(error)) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "The LLM provider or some of what the agent is assigned does not exist",
            });
          }
          if (isUniqueViolation(error)) {
            ctx.logger.warn({ name: input.name }, "Agent name already exists");
            throw new TRPCError({
              code: "CONFLICT",
              message: "An agent with this name already exists",
            });
          }
          throw error;
        }
      });

      let llmProviderName: string | null = null;
      if (agent.llmProviderId) {
        // The agent access check permits this system lookup of the linked provider name
        // eslint-disable-next-line no-restricted-syntax
        const db = await useDb();
        const llmProvider = await db
          .selectFrom("aiLlmProviders")
          .select("name")
          .where("id", "=", agent.llmProviderId)
          .executeTakeFirst();
        llmProviderName = llmProvider?.name ?? null;
      }

      return { ...agent, llmProviderName };
    }),

  update: authorizedProcedure([AiPermissions.AgentUpdateAll, AiPermissions.AgentUpdateOwn])
    .input(
      AgentSettingsSchema.omit({ type: true })
        .partial()
        .extend({
          id: z.uuid(),
          llmProviderId: z.uuid().nullish(),
          toolProviders: ToolProvidersSchema.optional(),
          ...AgentAssignmentsSchema.shape,
        }),
    )
    .mutation(async ({ ctx, input }) => {
      const {
        id,
        mcpServerIds,
        skillIds,
        toolResources,
        specialistIds,
        access,
        codeInterpreter,
        toolProviders,
        ...updateData
      } = input;

      const agent = await withUserTransaction(ctx.user, async (trx) => {
        try {
          const specialist = sql<boolean>`type = 'specialist'`;
          const updatedAgent = await trx
            .updateTable("aiAgents")
            .set({
              ...updateData,
              codeInterpreter: codeInterpreter ? specialist : codeInterpreter,
              toolProviders: toolProviders?.length
                ? sql<string[]>`CASE WHEN ${specialist} THEN ${[...new Set(toolProviders)]}::varchar[] ELSE '{}' END`
                : toolProviders,
              updatedAt: new Date(),
            })
            .where("id", "=", id)
            .returning([
              "id",
              "name",
              "description",
              "instructions",
              "greetingMessage",
              "priority",
              "type",
              "llmProviderId",
              "model",
              "summaryModel",
              "reasoningEffort",
              "codeInterpreter",
              "showToolCalls",
              "toolProviders",
              "streaming",
              "temperature",
              "maxTokens",
              "topP",
              "frequencyPenalty",
              "presencePenalty",
              "maxIterations",
              "timeoutSec",
              "maxContextChars",
              "maxToolResponseChars",
              "maxToolPartsChars",
            ])
            .executeTakeFirst();

          if (!updatedAgent) {
            ctx.logger.warn({ agentId: id }, "Agent not found");
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "Agent not found or you don't have permission to update it",
            });
          }

          if (toolProviders?.length) {
            checkSwitchableToolProviders(updatedAgent.toolProviders);
          }
          await syncAgentAssignments(trx, updatedAgent, {
            mcpServerIds,
            skillIds,
            toolResources,
            specialistIds,
            access,
          });

          ctx.logger.info({ agentId: id }, "Agent updated");
          return updatedAgent;
        } catch (error) {
          if (isRLSViolation(error)) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: "You don't have permission to update this agent or use what it is assigned",
            });
          }
          if (isForeignKeyViolation(error)) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "The LLM provider or some of what the agent is assigned does not exist",
            });
          }
          if (isUniqueViolation(error)) {
            ctx.logger.warn({ agentId: id, name: input.name }, "Agent name already exists");
            throw new TRPCError({
              code: "CONFLICT",
              message: "An agent with this name already exists",
            });
          }
          throw error;
        }
      });

      let llmProviderName: string | null = null;
      if (agent.llmProviderId) {
        // The agent access check permits this system lookup of the linked provider name
        // eslint-disable-next-line no-restricted-syntax
        const db = await useDb();
        const llmProvider = await db
          .selectFrom("aiLlmProviders")
          .select("name")
          .where("id", "=", agent.llmProviderId)
          .executeTakeFirst();
        llmProviderName = llmProvider?.name ?? null;
      }

      return { ...agent, llmProviderName };
    }),

  delete: authorizedProcedure([AiPermissions.AgentDeleteAll, AiPermissions.AgentDeleteOwn])
    .input(z.object({ id: z.uuid() }))
    .mutation(async ({ ctx, input }) => {
      return withUserTransaction(ctx.user, async (trx) => {
        try {
          const deleted = await trx
            .deleteFrom("aiAgents")
            .where("id", "=", input.id)
            .returning("id")
            .executeTakeFirst();

          if (!deleted) {
            ctx.logger.warn({ agentId: input.id }, "Agent not found");
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "Agent not found or you don't have permission to delete it",
            });
          }

          ctx.logger.info({ agentId: input.id }, "Agent deleted");
        } catch (error) {
          if (isRLSViolation(error)) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: "You don't have permission to delete this agent",
            });
          }
          throw error;
        }
      });
    }),

  ...sharedResourceAccessProcedures({
    resource: AgentResource,
    idKey: "agentId",
    label: "agent",
    readPermissions: [AiPermissions.AgentReadAll, AiPermissions.AgentReadOwn],
  }),

  listInvocable: authorizedProcedure([AiPermissions.AgentUseAll, AiPermissions.AgentUseOwn])
    .input(
      z.object({
        search: z.string().max(255).optional(),
        limit: SuggestionLimitSchema,
        id: z.uuid().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      return withResourceTransaction(ctx.user, AgentResource.type, "use", async (trx) => {
        let query = trx
          .selectFrom("aiAgents")
          .select(["aiAgents.id", "aiAgents.name", "aiAgents.description", "aiAgents.type", "aiAgents.priority"])
          .where(resourceAccessFilter(ctx.user, AgentResource, "use", `${AgentResource.table}.id`))
          .where("aiAgents.llmProviderId", "is not", null)
          .where((eb) => {
            return eb.exists(
              eb
                .selectFrom("aiAgentAccess")
                .select("aiAgentAccess.id")
                .whereRef("aiAgentAccess.agentId", "=", "aiAgents.id")
                .where("aiAgentAccess.role", "=", "user"),
            );
          });

        if (input.id) {
          query = query.where("aiAgents.id", "=", input.id);
        } else if (input.search) {
          query = query.where("aiAgents.name", "ilike", `%${input.search}%`);
        }

        const agents = await query
          .orderBy("aiAgents.priority", "desc")
          .orderBy("aiAgents.name", "asc")
          .limit(input.limit)
          .execute();

        ctx.logger.debug("Invocable agent list retrieved");
        return agents;
      });
    }),

  listSpecialists: authorizedProcedure([AiPermissions.AgentReadAll, AiPermissions.AgentReadOwn])
    .input(z.object({ triageAgentId: z.uuid() }))
    .query(async ({ ctx, input }) => {
      const agent = await withResourceTransaction(ctx.user, AgentResource.type, "read", (trx) => {
        return trx.selectFrom("aiAgents").select("id").where("id", "=", input.triageAgentId).executeTakeFirst();
      });

      if (!agent) {
        ctx.logger.warn({ triageAgentId: input.triageAgentId }, "Agent not found");
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Agent not found",
        });
      }

      // The agent access check permits this system lookup of linked specialists
      // eslint-disable-next-line no-restricted-syntax
      const db = await useDb();
      const specialists = await db
        .selectFrom("aiTriageSpecialists")
        .innerJoin("aiAgents", "aiAgents.id", "aiTriageSpecialists.specialistAgentId")
        .select(["aiAgents.id", "aiAgents.name"])
        .where("aiTriageSpecialists.triageAgentId", "=", input.triageAgentId)
        .orderBy("aiAgents.name", "asc")
        .execute();

      ctx.logger.debug({ triageAgentId: input.triageAgentId }, "Triage specialists list retrieved");
      return specialists;
    }),

  listMcpServers: authorizedProcedure([AiPermissions.AgentReadAll, AiPermissions.AgentReadOwn])
    .input(z.object({ agentId: z.uuid() }))
    .query(async ({ ctx, input }) => {
      const agent = await withResourceTransaction(ctx.user, AgentResource.type, "read", (trx) => {
        return trx.selectFrom("aiAgents").select("id").where("id", "=", input.agentId).executeTakeFirst();
      });

      if (!agent) {
        ctx.logger.warn({ agentId: input.agentId }, "Agent not found");
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Agent not found",
        });
      }

      // The agent access check permits this system lookup of linked MCP servers
      // eslint-disable-next-line no-restricted-syntax
      const db = await useDb();
      const mcpServers = await db
        .selectFrom("aiAgentMcpServers")
        .innerJoin("aiMcpServers", "aiMcpServers.id", "aiAgentMcpServers.mcpServerId")
        .select(["aiMcpServers.id", "aiMcpServers.name"])
        .where("aiAgentMcpServers.agentId", "=", input.agentId)
        .orderBy("aiMcpServers.name", "asc")
        .execute();

      ctx.logger.debug({ agentId: input.agentId }, "Agent MCP servers list retrieved");
      return mcpServers;
    }),

  listSkills: authorizedProcedure([AiPermissions.AgentReadAll, AiPermissions.AgentReadOwn])
    .input(z.object({ agentId: z.uuid() }))
    .query(async ({ ctx, input }) => {
      const agent = await withResourceTransaction(ctx.user, AgentResource.type, "read", (trx) => {
        return trx.selectFrom("aiAgents").select("id").where("id", "=", input.agentId).executeTakeFirst();
      });

      if (!agent) {
        ctx.logger.warn({ agentId: input.agentId }, "Agent not found");
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Agent not found",
        });
      }

      // The agent access check permits this system lookup of linked skills
      // eslint-disable-next-line no-restricted-syntax
      const db = await useDb();
      const skills = await db
        .selectFrom("aiAgentSkills")
        .innerJoin("aiSkills", "aiSkills.id", "aiAgentSkills.skillId")
        .select(["aiSkills.id", "aiSkills.name"])
        .where("aiAgentSkills.agentId", "=", input.agentId)
        .orderBy("aiSkills.name", "asc")
        .execute();

      ctx.logger.debug({ agentId: input.agentId }, "Agent skills list retrieved");
      return skills;
    }),

  listToolProviders: authorizedProcedure([
    AiPermissions.AgentReadAll,
    AiPermissions.AgentReadOwn,
    AiPermissions.AgentCreate,
  ]).query(() => {
    return getToolProviders().map((provider) => ({
      name: provider.name,
      label: provider.label,
      description: provider.description,
      assignable: hasToolResources(provider),
    }));
  }),

  searchToolResources: authorizedProcedure([
    AiPermissions.AgentCreate,
    AiPermissions.AgentUpdateAll,
    AiPermissions.AgentUpdateOwn,
  ])
    .input(
      z.object({
        provider: z.string().min(1).max(100),
        search: z.string().max(255).optional(),
        limit: SuggestionLimitSchema,
      }),
    )
    .query(async ({ ctx, input }) => {
      const provider = requireResourceToolProvider(input.provider);

      return withResourceTransaction(ctx.user, provider.resource.type, "use", async (trx) => {
        const resources = await listToolResources(trx, provider, { search: input.search, limit: input.limit });

        ctx.logger.debug({ provider: provider.name }, "Tool resource list retrieved");
        return resources;
      });
    }),

  listToolResources: authorizedProcedure([AiPermissions.AgentReadAll, AiPermissions.AgentReadOwn])
    .input(z.object({ agentId: z.uuid() }))
    .query(async ({ ctx, input }) => {
      const agent = await withResourceTransaction(ctx.user, AgentResource.type, "read", (trx) => {
        return trx.selectFrom("aiAgents").select("id").where("id", "=", input.agentId).executeTakeFirst();
      });

      if (!agent) {
        ctx.logger.warn({ agentId: input.agentId }, "Agent not found");
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Agent not found",
        });
      }

      // The agent access check permits this system lookup of assigned resources
      // eslint-disable-next-line no-restricted-syntax
      const db = await useDb();
      const assigned = await db
        .selectFrom("aiAgentToolResources")
        .select(["resourceType", "resourceId"])
        .where("agentId", "=", input.agentId)
        .execute();

      const resources: { provider: string; id: string; name: string }[] = [];
      for (const provider of getToolProviders().filter(hasToolResources)) {
        const ids = assigned
          .filter((resource) => resource.resourceType === provider.resource.type)
          .map((resource) => resource.resourceId);
        for (const resource of await listToolResources(db, provider, { ids })) {
          resources.push({ provider: provider.name, ...resource });
        }
      }

      ctx.logger.debug({ agentId: input.agentId }, "Agent tool resources list retrieved");
      return resources;
    }),

  testModel: authorizedProcedure([AiPermissions.LlmProviderUseAll, AiPermissions.LlmProviderUseOwn])
    .input(
      z
        .object({
          llmProviderId: z.uuid(),
          model: z.string().trim().min(1).max(100),
          reasoningEffort: z.string().max(20).trim().default(""),
          streaming: z.boolean().default(true),
        })
        .extend(
          AgentExecutorParametersSchema.pick({
            temperature: true,
            maxTokens: true,
            topP: true,
            frequencyPenalty: true,
            presencePenalty: true,
          }).shape,
        ),
    )
    .mutation(async ({ ctx, input }) => {
      const llmProvider = await withUserTransaction(ctx.user, async (trx) => {
        const usable = await usableResourceIds(trx, LlmProviderResource, [input.llmProviderId]);
        if (usable.length === 0) {
          return undefined;
        }

        return trx
          .selectFrom("aiLlmProviders")
          .select(["apiUrl", "apiType", "apiKey", "headers"])
          .where("id", "=", input.llmProviderId)
          .executeTakeFirst();
      });

      if (!llmProvider) {
        ctx.logger.warn({ llmProviderId: input.llmProviderId }, "LLM provider not found");
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "LLM provider not found or you don't have permission to use it",
        });
      }

      const llmClient = new LlmClient({
        apiUrl: llmProvider.apiUrl,
        apiType: llmProvider.apiType,
        ...decryptLlmProviderSecrets(llmProvider),
        model: input.model,
        streaming: input.streaming,
      });

      return llmClient.testModel({
        reasoning: input.reasoningEffort ? { effort: input.reasoningEffort } : undefined,
        temperature: input.temperature ?? undefined,
        max_output_tokens: input.maxTokens ?? undefined,
        top_p: input.topP ?? undefined,
        frequency_penalty: input.frequencyPenalty ?? undefined,
        presence_penalty: input.presencePenalty ?? undefined,
      });
    }),
});
