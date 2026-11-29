import type enUS from "./en-US";

export default (): ReturnType<typeof enUS> => ({
  connectors: {
    pages: {
      studio: {
        connectors: {
          title: "Gestión de conexiones",
          description: "Gestionar conexiones",
          tab: "Conectores",
          table: {
            name: "Nombre",
            description: "Descripción",
            type: "Tipo",
          },
          actions: {
            create: {
              success: {
                title: "Éxito",
                description: "Conexión creada correctamente",
              },
              error: {
                title: "Error",
                description: "Error al crear la conexión",
              },
            },
            update: {
              success: {
                title: "Éxito",
                description: "Conexión actualizada correctamente",
              },
              error: {
                title: "Error",
                description: "Error al actualizar la conexión",
              },
            },
            delete: {
              success: {
                title: "Éxito",
                description: "Conexión eliminada correctamente",
              },
              error: {
                title: "Error",
                description: "Error al eliminar la conexión",
              },
            },
          },
          create: {
            title: "Crear conexión",
            description: "Añadir una nueva conexión",
          },
          edit: {
            title: "Editar conexión",
            description: "Actualizar la configuración de la conexión",
          },
          delete: {
            title: "Eliminar conexión",
            description: "Confirmar la eliminación permanente de esta conexión",
            confirm: '¿Está seguro de que desea eliminar la conexión "{name}"?',
          },
          form: {
            name: {
              label: "Nombre",
              placeholder: "Introduzca el nombre de la conexión",
            },
            description: {
              label: "Descripción",
              placeholder: "Introduzca la descripción de la conexión",
            },
            documentation: {
              label: "Documentación",
              placeholder:
                "Describa el esquema de la base de datos y sus relaciones, e incluya ejemplos de consultas para ayudar al agente a generar consultas correctas",
            },
            type: {
              label: "Tipo",
              placeholder: "Seleccione un tipo de conector",
              unsupported: "Este tipo de conector no se admite",
            },
            testConnection: {
              label: "Probar conexión",
              testing: "Probando...",
              success: "Conexión exitosa",
              error: "Conexión fallida",
            },
            cancel: "Cancelar",
            create: "Crear",
            save: "Guardar",
          },
        },
      },
    },
    components: {
      connections: {
        sqlServerFields: {
          azureTenantId: {
            label: "Tenant ID",
            placeholder: "Introduzca el tenant ID de Microsoft Entra ID",
          },
          azureClientId: {
            label: "Client ID",
            placeholder: "Introduzca el client ID de Microsoft Entra ID",
          },
          azureClientSecret: {
            label: "Client secret",
            placeholder: "Introduzca el client secret de Microsoft Entra ID",
          },
        },
        urlFields: {
          connectionString: {
            label: "Cadena de conexión",
          },
          authType: {
            label: "Autenticación",
            placeholder: "Seleccione un tipo de autenticación",
            options: {
              basic: "Usuario y contraseña",
              "azure-service-principal": "Service principal de Microsoft Entra ID",
              "azure-managed-identity": "Managed identity de Microsoft Entra ID",
              none: "Sin autenticación",
            },
          },
          username: {
            label: "Nombre de usuario",
            placeholder: "Introduzca el nombre de usuario de la conexión",
          },
          password: {
            label: "Contraseña",
            placeholder: "Introduzca la contraseña de la conexión",
          },
        },
      },
    },
  },
});
