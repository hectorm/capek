import type { Config } from "dompurify";
import DOMPurify from "dompurify";

export type NewTabLinks = "all" | "external";

interface SanitizeOptions {
  returnFragment?: boolean;
  newTab?: NewTabLinks;
}

const htmlConfig = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: ["style", "form", "dialog", "template"],
  FORBID_ATTR: [
    "style",
    "class",
    "popover",
    "popovertarget",
    "popovertargetaction",
    "command",
    "commandfor",
    "srcset",
    "poster",
    "background",
  ],
} satisfies Config;

const isExternalLink = (href: string | null): boolean => {
  return URL.parse(href ?? "", window.location.href)?.origin !== window.location.origin;
};

export function sanitizeHtml(html: string, options?: SanitizeOptions & { returnFragment?: false }): string;
export function sanitizeHtml(html: string, options: SanitizeOptions & { returnFragment: true }): DocumentFragment;
export function sanitizeHtml(
  html: string,
  { returnFragment, newTab = "all" }: SanitizeOptions = {},
): string | DocumentFragment {
  if (!DOMPurify.isSupported) {
    throw new Error("HTML can only be sanitized in the browser");
  }

  const fragment = DOMPurify.sanitize(html, { ...htmlConfig, RETURN_DOM_FRAGMENT: true });

  for (const element of fragment.querySelectorAll('[src]:not([src^="data:"])')) {
    element.removeAttribute("src");
  }

  for (const link of fragment.querySelectorAll("a, area")) {
    if (newTab === "all" || isExternalLink(link.getAttribute("href"))) {
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer nofollow");
    }
  }

  if (returnFragment) {
    return fragment;
  }

  const template = document.createElement("template");
  template.content.append(fragment);
  return template.innerHTML;
}
