import type { CookieRef } from "nuxt/app";
import { useCookie } from "nuxt/app";

import { PREFERENCE_COOKIE_MAX_AGE_SEC } from "#layers/core/app/utils/cookies";

export type CollectionLayout = "list" | "grid";

export const useCollectionLayout = (cookieName: string): CookieRef<CollectionLayout> => {
  return useCookie<CollectionLayout>(cookieName, {
    default: () => "list",
    maxAge: PREFERENCE_COOKIE_MAX_AGE_SEC,
    sameSite: "lax",
  });
};
