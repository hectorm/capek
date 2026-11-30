import { Marked } from "marked";

import type { NewTabLinks } from "#layers/core/app/utils/sanitize-html";
import { sanitizeHtml } from "#layers/core/app/utils/sanitize-html";

const marked = new Marked({ gfm: true });

interface MarkdownOptions {
  // Render single line breaks as <br>
  breaks?: boolean;
  // Open all links or only external ones in a new tab
  newTab?: NewTabLinks;
}

export const mdToHtml = (md = "", { breaks, newTab }: MarkdownOptions = {}): string => {
  return sanitizeHtml(marked.parse(md, { async: false, breaks }), { newTab });
};

export const mdToFragment = (md = "", { breaks, newTab }: MarkdownOptions = {}): DocumentFragment => {
  return sanitizeHtml(marked.parse(md, { async: false, breaks }), { returnFragment: true, newTab });
};

export const mdToBlocks = (md = ""): string[] => {
  const tokens = marked.lexer(md);
  if (tokens.some((token) => token.type === "html" || token.type === "def")) {
    return [md];
  }
  return tokens.filter((token) => token.type !== "space").map((token) => token.raw);
};
