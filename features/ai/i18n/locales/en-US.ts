export default () => ({
  ai: {
    pages: {
      welcome: {
        title: "Welcome",
        description: "Start a conversation",
        newChat: "New chat",
        prompt: {
          enterMessage: "Type your message here...",
        },
        actions: {
          fetchAgents: {
            error: {
              title: "Error",
              description: "Failed to load agents",
            },
          },
          fetchChats: {
            error: {
              title: "Error",
              description: "Failed to load chat sessions",
            },
          },
          createChat: {
            error: {
              title: "Error",
              description: "Failed to create chat session",
            },
          },
        },
      },
      chat: {
        title: "Chat",
        description: "Chat session",
        untitled: "Untitled",
        session: {
          actions: {
            delete: {
              success: {
                title: "Success",
                description: "Chat session deleted successfully",
              },
              error: {
                title: "Error",
                description: "Failed to delete chat session",
              },
            },
          },
          delete: {
            title: "Delete chat session",
            description: "Confirm the permanent removal of this chat session",
            confirm: 'Are you sure you want to delete the chat session "{name}"?',
          },
        },
        toolCalls: {
          calls: "{count} calls",
          tools: "{count} tool calls",
        },
        errors: {
          timeout: "The answer took longer than the agent is allowed to",
          maxIterations: "The agent reached its maximum number of steps without finishing the answer",
          refusal: "The model declined to answer this request",
          maxOutputTokens: "The answer was cut off because it reached the maximum number of tokens",
        },
        editMessage: "Edit message",
        dateGroups: {
          today: "Today",
          yesterday: "Yesterday",
          lastWeek: "Last 7 days",
          lastMonth: "Last month",
        },
        actions: {
          menu: "Actions menu",
          copy: "Copy",
          edit: "Edit",
          cancel: "Cancel",
          resend: "Resend",
          retry: "Retry",
          regenerate: "Regenerate",
          rename: "Rename",
          delete: "Delete",
          fetchChat: {
            error: {
              title: "Error",
              description: "Failed to load chat session",
            },
          },
          sendMessage: {
            error: {
              title: "Error",
              description: "Failed to send message",
            },
          },
          retryMessage: {
            error: {
              title: "Error",
              description: "Failed to retry message",
            },
          },
          regenerateMessage: {
            error: {
              title: "Error",
              description: "Failed to regenerate message",
            },
          },
          deleteMessage: {
            error: {
              title: "Error",
              description: "Failed to delete message",
            },
          },
          renameSession: {
            success: {
              title: "Success",
              description: "Chat session renamed successfully",
            },
            error: {
              title: "Error",
              description: "Failed to rename chat session",
            },
          },
          updateSession: {
            error: {
              title: "Error",
              description: "Failed to update chat session",
            },
          },
        },
      },
      studio: {
        agents: {
          title: "Agent management",
          description: "Manage AI agents",
          tab: "Agents",
          table: {
            name: "Name",
            description: "Description",
            type: "Type",
            model: "Model",
            priority: "Priority",
          },
          actions: {
            create: {
              success: {
                title: "Success",
                description: "Agent created successfully",
              },
              error: {
                title: "Error",
                description: "Failed to create agent",
              },
            },
            update: {
              success: {
                title: "Success",
                description: "Agent updated successfully",
              },
              error: {
                title: "Error",
                description: "Failed to update agent",
              },
            },
            delete: {
              success: {
                title: "Success",
                description: "Agent deleted successfully",
              },
              error: {
                title: "Error",
                description: "Failed to delete agent",
              },
            },
          },
          create: {
            title: "Create agent",
            description: "Add a new agent",
          },
          edit: {
            title: "Edit agent",
            description: "Update agent settings",
          },
          delete: {
            title: "Delete agent",
            description: "Confirm the permanent removal of this agent",
            confirm: 'Are you sure you want to delete the agent "{name}"?',
          },
          form: {
            name: {
              label: "Name",
              placeholder: "Enter agent name",
            },
            description: {
              label: "Description",
              placeholder: "Enter agent description",
            },
            instructions: {
              label: "Instructions",
              placeholder: "Provide specific instructions for the agent's behavior and responses",
            },
            greetingMessage: {
              label: "Greeting message",
              placeholder: "Message shown to users at the start of a chat session with this agent",
            },
            priority: {
              label: "Priority",
              hint: "Agents with a higher priority are listed first",
            },
            type: {
              label: "Type",
              specialist: "Specialist",
              triage: "Triage",
            },
            specialists: {
              label: "Specialists",
              placeholder: "Select specialists (triage only)",
            },
            llmProvider: {
              label: "LLM provider",
              placeholder: "Select an LLM provider",
            },
            model: {
              label: "Model",
              placeholder: "Model to use for this agent",
            },
            summaryModel: {
              label: "Summary model",
              placeholder: "Leave empty to use the main model",
            },
            reasoningEffort: {
              label: "Reasoning effort",
              placeholder: "Leave empty to use the model default",
            },
            mcpServers: {
              label: "MCP servers",
              placeholder: "Select MCP servers",
              hint: "MCP servers available to the agent during execution",
            },
            skills: {
              label: "Skills",
              placeholder: "Select skills",
              hint: "Skills available to the agent during execution",
            },
            toolResources: {
              placeholder: "Select resources",
              hint: "Resources whose tools are available to the agent during execution",
            },
            codeInterpreter: {
              label: "Code interpreter",
              description: "Enable code execution for this agent",
            },
            showToolCalls: {
              label: "Tool calls",
              description: "Show the tool calls of this agent",
            },
            streaming: {
              label: "Streaming",
              description: "Enable streaming responses for this agent",
            },
            advancedSettings: {
              label: "Advanced settings",
              customized: "{count} customized",
              default: "Default: {value}",
            },
            temperature: {
              label: "Temperature",
              hint: "Controls randomness (0 = focused, 2 = creative)",
            },
            maxTokens: {
              label: "Max tokens",
              hint: "Maximum response length",
            },
            topP: {
              label: "Top-p",
              hint: "Limits word choices to the most likely options (lower = more predictable)",
            },
            frequencyPenalty: {
              label: "Frequency penalty",
              hint: "Reduces repetition of tokens",
            },
            presencePenalty: {
              label: "Presence penalty",
              hint: "Encourages new topics",
            },
            maxIterations: {
              label: "Max iterations",
              hint: "Maximum number of tool call iterations per agent execution",
            },
            timeoutSec: {
              label: "Timeout (seconds)",
              hint: "Maximum execution time in seconds before the agent is terminated",
            },
            maxContextChars: {
              label: "Max context characters",
              hint: "Maximum total characters for the message context sent to the model",
            },
            maxToolResponseChars: {
              label: "Max tool response characters",
              hint: "Maximum characters for a single tool response before truncation",
            },
            maxToolPartsChars: {
              label: "Max tool parts characters",
              hint: "Maximum total characters for what the tools show in a single answer, such as charts",
            },
            testModel: {
              label: "Test model",
              testing: "Testing...",
              success: "Model test successful",
              error: "Model test failed",
            },
            cancel: "Cancel",
            create: "Create",
            save: "Save",
          },
        },
        llmProviders: {
          title: "LLM provider management",
          description: "Manage LLM providers",
          tab: "LLM providers",
          table: {
            name: "Name",
            description: "Description",
            apiUrl: "API URL",
          },
          actions: {
            create: {
              success: {
                title: "Success",
                description: "LLM provider created successfully",
              },
              error: {
                title: "Error",
                description: "Failed to create LLM provider",
              },
            },
            update: {
              success: {
                title: "Success",
                description: "LLM provider updated successfully",
              },
              error: {
                title: "Error",
                description: "Failed to update LLM provider",
              },
            },
            delete: {
              success: {
                title: "Success",
                description: "LLM provider deleted successfully",
              },
              error: {
                title: "Error",
                description: "Failed to delete LLM provider",
              },
            },
          },
          create: {
            title: "Create LLM provider",
            description: "Add a new LLM provider",
          },
          edit: {
            title: "Edit LLM provider",
            description: "Update LLM provider settings",
          },
          delete: {
            title: "Delete LLM provider",
            description: "Confirm the permanent removal of this LLM provider",
            confirm: 'Are you sure you want to delete the LLM provider "{name}"?',
          },
          form: {
            name: {
              label: "Name",
              placeholder: "Enter LLM provider name",
            },
            description: {
              label: "Description",
              placeholder: "Enter LLM provider description",
            },
            apiUrl: {
              label: "API URL",
              placeholder: "https://api.example.com/v1",
            },
            apiType: {
              label: "API type",
              chatCompletions: "Chat Completions",
              responses: "Responses",
              messages: "Messages",
            },
            apiKey: {
              label: "API key",
              placeholder: "Enter API key",
            },
            headers: {
              label: "Custom headers",
              namePlaceholder: "Header name",
              valuePlaceholder: "Header value",
              add: "Add header",
              remove: "Remove header",
            },
            testConnection: {
              label: "Test connection",
              testing: "Testing...",
              success: "Connection successful",
              error: "Connection failed",
            },
            cancel: "Cancel",
            create: "Create",
            save: "Save",
          },
        },
        mcpServers: {
          title: "MCP server management",
          description: "Manage MCP servers",
          tab: "MCP servers",
          table: {
            name: "Name",
            description: "Description",
            url: "URL",
          },
          actions: {
            create: {
              success: {
                title: "Success",
                description: "MCP server created successfully",
              },
              error: {
                title: "Error",
                description: "Failed to create MCP server",
              },
            },
            update: {
              success: {
                title: "Success",
                description: "MCP server updated successfully",
              },
              error: {
                title: "Error",
                description: "Failed to update MCP server",
              },
            },
            delete: {
              success: {
                title: "Success",
                description: "MCP server deleted successfully",
              },
              error: {
                title: "Error",
                description: "Failed to delete MCP server",
              },
            },
          },
          create: {
            title: "Create MCP server",
            description: "Add a new MCP server",
          },
          edit: {
            title: "Edit MCP server",
            description: "Update MCP server settings",
          },
          delete: {
            title: "Delete MCP server",
            description: "Confirm the permanent removal of this MCP server",
            confirm: 'Are you sure you want to delete the MCP server "{name}"?',
          },
          form: {
            name: {
              label: "Name",
              placeholder: "Enter MCP server name",
            },
            description: {
              label: "Description",
              placeholder: "Enter MCP server description",
            },
            url: {
              label: "URL",
              placeholder: "http://example.com/mcp",
            },
            authType: {
              label: "Authorization",
              headers: "Headers",
              oauth: "OAuth",
            },
            oauthClientId: {
              label: "Client ID",
              placeholder: "Enter client ID",
              hint: 'Client registered with the redirect URI "{redirectUri}"',
            },
            oauthClientSecret: {
              label: "Client secret",
              placeholder: "Enter client secret",
            },
            oauthIssuer: {
              label: "Authorization server",
              placeholder: "https://login.example.com",
              required: "A client ID needs the issuer of its authorization server",
            },
            oauthResourceIndicator: {
              label: "Resource indicator",
              description: "Identify the MCP server in authorization requests",
            },
            headers: {
              label: "Custom headers",
              namePlaceholder: "Header name",
              valuePlaceholder: "Header value",
              add: "Add header",
              remove: "Remove header",
            },
            stateful: {
              label: "Stateful session",
              description: "Server maintains state across requests",
            },
            advancedSettings: {
              label: "Advanced settings",
              customized: "{count} customized",
              default: "Default: {value}",
            },
            toolCallTimeoutSec: {
              label: "Tool call timeout (seconds)",
              hint: "Maximum time in seconds to wait for a tool call response",
            },
            testConnection: {
              label: "Test connection",
              testing: "Testing...",
              success: "Connection successful",
              error: "Connection failed",
            },
            cancel: "Cancel",
            create: "Create",
            save: "Save",
          },
        },
        skills: {
          title: "Skill management",
          description: "Manage skills for agents",
          tab: "Skills",
          table: {
            name: "Name",
            description: "Description",
          },
          actions: {
            create: {
              success: {
                title: "Success",
                description: "Skill created successfully",
              },
              error: {
                title: "Error",
                description: "Failed to create skill",
              },
            },
            update: {
              success: {
                title: "Success",
                description: "Skill updated successfully",
              },
              error: {
                title: "Error",
                description: "Failed to update skill",
              },
            },
            delete: {
              success: {
                title: "Success",
                description: "Skill deleted successfully",
              },
              error: {
                title: "Error",
                description: "Failed to delete skill",
              },
            },
          },
          create: {
            title: "Create skill",
            description: "Add a new skill",
          },
          edit: {
            title: "Edit skill",
            description: "Update skill settings",
          },
          delete: {
            title: "Delete skill",
            description: "Confirm the permanent removal of this skill",
            confirm: 'Are you sure you want to delete the skill "{name}"?',
          },
          form: {
            name: {
              label: "Name",
              placeholder: "Enter skill name",
            },
            description: {
              label: "Description",
              placeholder: "Enter skill description",
            },
            documentation: {
              label: "Documentation",
              placeholder: "Enter documentation",
            },
            code: {
              label: "Code",
              placeholder: "Enter JavaScript code",
            },
            cancel: "Cancel",
            create: "Create",
            save: "Save",
          },
        },
      },
      settings: {
        general: {
          categories: {
            welcome: "Welcome page",
          },
          fields: {
            "ai.quickChats": {
              label: "Quick chat prompts",
              description: "Predefined prompts shown on the welcome page",
              placeholder: "Enter a prompt",
              add: "Add prompt",
              remove: "Remove prompt",
            },
          },
        },
        connections: {
          title: "My connections",
          description: "MCP servers that agents use on your behalf",
          tab: "My connections",
          table: {
            name: "Name",
            description: "Description",
          },
          actions: {
            delete: {
              success: {
                title: "Success",
                description: "Connection deleted successfully",
              },
              error: {
                title: "Error",
                description: "Failed to delete connection",
              },
            },
          },
          delete: {
            title: "Delete connection",
            description: "Confirm the permanent removal of this connection",
            confirm: 'Are you sure you want to delete the connection "{name}"?',
          },
        },
      },
    },
    components: {
      agentSelect: {
        label: "Select agent",
      },
      chat: {
        authorizationPrompt: {
          title: "Connect {name}",
          description: "Connect this MCP server so your agents can use it on your behalf",
          connect: "Connect",
        },
        renameModal: {
          title: "Rename chat session",
          description: "Enter a new title for this chat session",
          form: {
            title: {
              label: "Title",
              placeholder: "Enter chat session title",
            },
            save: {
              label: "Save",
            },
            cancel: {
              label: "Cancel",
            },
          },
        },
        chartFrame: {
          title: "Chart",
          error: "The chart could not be displayed",
          export: {
            label: "Download",
            png: "PNG image",
            svg: "SVG image",
          },
          fullscreen: {
            enter: "Full screen",
            exit: "Exit full screen",
          },
        },
        tableView: {
          rows: "Rows: {total}",
          filtered: "Rows: {shown} of {total}",
          preview: "First {shown} rows of {total}",
          showAll: "Show all",
          sort: "Sort by {column}",
          filter: "Filter by {column}",
          search: "Search",
          export: {
            label: "Download CSV",
          },
          fullscreen: {
            enter: "Full screen",
            exit: "Exit full screen",
          },
          error: {
            title: "Error",
            description: "Failed to load the table",
          },
        },
        sessionsSidebar: {
          history: "Chat history",
          deleteChat: "Delete chat",
        },
      },
    },
    tools: {
      charts: {
        label: "Charts",
        description: "Enable charts for this agent",
      },
      connectors: {
        label: "SQL connections",
      },
      tables: {
        label: "Tables",
        description: "Enable tables for this agent",
      },
    },
  },
});
