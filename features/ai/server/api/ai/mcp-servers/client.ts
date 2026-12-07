import { defineEventHandler } from "h3";
import { useRuntimeConfig } from "nitropack/runtime/config";

import { authorizationCallbackUrl, clientMetadataUrl } from "#layers/ai/server/lib/mcp/authorization";
import { getSetting } from "#layers/core/server/lib/settings";

// Authorization servers read the client ID metadata document without a session
export default defineEventHandler(async () => {
  return {
    client_id: clientMetadataUrl(),
    client_name: await getSetting("branding.name"),
    client_uri: new URL("/", useRuntimeConfig().rootUrl).href,
    redirect_uris: [authorizationCallbackUrl()],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
});
