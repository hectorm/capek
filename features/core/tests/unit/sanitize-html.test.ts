// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { sanitizeHtml } from "#layers/core/app/utils/sanitize-html";

describe("HTML sanitizer", () => {
  it("sanitizes a fragment and then returns to string output", () => {
    const input = [
      '<p style="position: fixed">Documentation</p>',
      '<a href="https://example.com">Example</a>',
      '<img src="/example.png">',
      '<template><img src="/example.png"></template>',
    ].join("");
    const fragment = sanitizeHtml(input, { returnFragment: true });

    expect(fragment).toBeInstanceOf(DocumentFragment);
    expect(fragment.querySelector("p")?.textContent).toBe("Documentation");
    expect(fragment.querySelector("[style], img[src], template")).toBeNull();
    expect(fragment.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
    expect(fragment.querySelector("a")?.getAttribute("rel")).toBe("noopener noreferrer nofollow");
    expect(sanitizeHtml(input)).toBeTypeOf("string");
  });

  it("opens only the links that leave the application in a new tab on request", () => {
    const input = '<a href="https://example.com">Example</a><a href="/repository">Files</a>';
    const fragment = sanitizeHtml(input, { returnFragment: true, newTab: "external" });

    expect(fragment.querySelector('a[href="https://example.com"]')?.getAttribute("target")).toBe("_blank");
    expect(fragment.querySelector('a[href="/repository"]')?.hasAttribute("target")).toBe(false);
  });
});
