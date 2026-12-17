import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MiniMarkdown } from "./miniMarkdown.js";

const html = (text: string) => renderToStaticMarkup(createElement(MiniMarkdown, { text }));

describe("MiniMarkdown", () => {
  it("renders headings, lists, bold and paragraphs", () => {
    expect(html("## Groceries\nOver by **$40**.\n\n- one\n- two\n1. first")).toBe(
      '<div class="meeting-markdown"><h4>Groceries</h4><p>Over by <strong>$40</strong>.</p>' +
        "<ul><li>one</li><li>two</li></ul><ol><li>first</li></ol></div>",
    );
  });

  it("never passes HTML through", () => {
    expect(html("<img src=x onerror=alert(1)>")).toContain("&lt;img");
  });
});
