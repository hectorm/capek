export default () => ({
  connectors: {
    pages: {
      studio: {
        connectors: {
          title: "Connection management",
          description: "Manage connections",
          tab: "Connectors",
          table: {
            name: "Name",
            description: "Description",
            type: "Type",
          },
          actions: {
            create: {
              success: {
                title: "Success",
                description: "Connection created successfully",
              },
              error: {
                title: "Error",
                description: "Failed to create connection",
              },
            },
            update: {
              success: {
                title: "Success",
                description: "Connection updated successfully",
              },
              error: {
                title: "Error",
                description: "Failed to update connection",
              },
            },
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
          create: {
            title: "Create connection",
            description: "Add a new connection",
          },
          edit: {
            title: "Edit connection",
            description: "Update connection settings",
          },
          delete: {
            title: "Delete connection",
            description: "Confirm the permanent removal of this connection",
            confirm: 'Are you sure you want to delete the connection "{name}"?',
          },
          form: {
            name: {
              label: "Name",
              placeholder: "Enter connection name",
            },
            description: {
              label: "Description",
              placeholder: "Enter connection description",
            },
            documentation: {
              label: "Documentation",
              placeholder:
                "Describe the database schema, relationships, and include example queries to help the agent generate correct queries",
            },
            type: {
              label: "Type",
              placeholder: "Select a connector type",
              unsupported: "This type of connector is not supported",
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
      },
    },
    components: {
      connections: {
        sqlServerFields: {
          azureTenantId: {
            label: "Tenant ID",
            placeholder: "Enter Microsoft Entra ID tenant ID",
          },
          azureClientId: {
            label: "Client ID",
            placeholder: "Enter Microsoft Entra ID client ID",
          },
          azureClientSecret: {
            label: "Client secret",
            placeholder: "Enter Microsoft Entra ID client secret",
          },
        },
        urlFields: {
          connectionString: {
            label: "Connection string",
          },
          authType: {
            label: "Authentication",
            placeholder: "Select an authentication type",
            options: {
              basic: "Username and password",
              "azure-service-principal": "Microsoft Entra ID service principal",
              "azure-managed-identity": "Microsoft Entra ID managed identity",
              none: "No authentication",
            },
          },
          username: {
            label: "Username",
            placeholder: "Enter connection username",
          },
          password: {
            label: "Password",
            placeholder: "Enter connection password",
          },
        },
      },
    },
  },
});
