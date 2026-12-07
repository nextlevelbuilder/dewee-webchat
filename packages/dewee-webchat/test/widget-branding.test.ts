// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { defineDeweeChat, type DeweeChatElement } from "../src/index";
import {
  BRANDING_DEFAULT_HREF, buildBrandingHref, parseBrandingCta, sanitizeBlueprintSlug, sanitizeBrandingHref, sanitizeUtmSource,
} from "../src/widget/branding";
import { locales } from "../src/widget/i18n";

const DEFAULT_LINK = "https://dewee.sh/?utm_source=webchat&utm_medium=widget";

describe("badge link sanitization", () => {
  it.each([
    ["https://dewee.sh", "https://dewee.sh/"],
    ["https://dewee.sh/blueprints/support-desk", "https://dewee.sh/blueprints/support-desk"],
    ["  https://www.dewee.sh/vi/pricing  ", "https://www.dewee.sh/vi/pricing"],
    ["HTTPS://DEWEE.SH/features#how", "https://dewee.sh/features#how"],
  ])("keeps the allowlisted https URL %s", (input, expected) => {
    expect(sanitizeBrandingHref(input)).toBe(expected);
  });

  it.each([
    ["javascript:alert(1)"],
    ["JaVaScRiPt:alert(1)"],
    ["  javascript:alert(1)"],
    ["java\nscript:alert(1)"],
    ["data:text/html,<script>alert(1)</script>"],
    ["vbscript:msgbox(1)"],
    ["blob:https://dewee.sh/1"],
    ["http://dewee.sh"],
    ["//dewee.sh"],
    ["/pricing"],
    ["dewee.sh"],
    ["https://dewee.sh@evil.example"],
    ["https://user:pass@dewee.sh"],
    ["https://dewee.sh.evil.example"],
    ["https://evildewee.sh"],
    ["https://cdn.dewee.sh/upload.html"],
    ["https://app.dewee.sh"],
    ["https://dewee.sh:8443"],
    ["https://evil.example/?next=https://dewee.sh"],
    [""],
    ["   "],
    [undefined],
    [null],
    [42],
    [{ toString: () => "https://dewee.sh" }],
  ])("falls back to the default for %j", (input) => {
    expect(sanitizeBrandingHref(input)).toBe(BRANDING_DEFAULT_HREF);
  });
});

describe("badge link attribution parameters", () => {
  it("adds the default source and medium to the default target", () => {
    expect(buildBrandingHref()).toBe(DEFAULT_LINK);
    expect(buildBrandingHref({})).toBe(DEFAULT_LINK);
  });

  it("adds the blueprint and a custom source", () => {
    const url = new URL(buildBrandingHref({ brandingHref: "https://dewee.sh/blueprints", blueprintSlug: "Support-Desk", utmSource: "Acme_Demo" }));
    expect(url.origin + url.pathname).toBe("https://dewee.sh/blueprints");
    expect([...url.searchParams]).toEqual([["utm_source", "acme_demo"], ["utm_medium", "widget"], ["blueprint", "support-desk"]]);
  });

  it("replaces parameters already on the target instead of duplicating them", () => {
    const url = new URL(buildBrandingHref({ brandingHref: "https://dewee.sh/p/demo?utm_source=evil&utm_medium=x&blueprint=other&ref=keep#top" }));
    expect(url.searchParams.getAll("utm_source")).toEqual(["webchat"]);
    expect(url.searchParams.getAll("utm_medium")).toEqual(["widget"]);
    expect(url.searchParams.has("blueprint")).toBe(false);
    expect(url.searchParams.get("ref")).toBe("keep");
    expect(url.hash).toBe("#top");
  });

  it.each([
    ["a b"], ["<script>"], ["a&utm_medium=x"], ["a=b"], ["-lead"], ["trail-"], ["x".repeat(65)], ["tiếng-việt"], [""], [undefined], [7], [["a"]],
  ])("ignores the unsafe source or slug %j", (value) => {
    expect(sanitizeUtmSource(value)).toBe("webchat");
    expect(sanitizeBlueprintSlug(value)).toBeUndefined();
    expect(buildBrandingHref({ utmSource: value, blueprintSlug: value })).toBe(DEFAULT_LINK);
  });

  it("accepts short identifiers up to 64 characters", () => {
    expect(sanitizeBlueprintSlug("a")).toBe("a");
    expect(sanitizeBlueprintSlug("x".repeat(64))).toBe("x".repeat(64));
    expect(sanitizeUtmSource(" partner.site-1 ")).toBe("partner.site-1");
  });

  it("only knows the remix and try calls to action", () => {
    expect(parseBrandingCta("remix")).toBe("remix");
    expect(parseBrandingCta(" TRY ")).toBe("try");
    for (const value of ["", "buy", "<b>remix</b>", undefined, true, 1]) expect(parseBrandingCta(value)).toBeUndefined();
  });
});

describe("badge in <dewee-chat>", () => {
  const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
  beforeAll(() => defineDeweeChat());
  afterEach(() => { document.body.replaceChildren(); localStorage.clear(); vi.unstubAllGlobals(); document.documentElement.lang = ""; });

  function mount(attrs: Record<string, string> = {}): DeweeChatElement {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const path = new URL(url, "https://site.test").pathname;
      if (path.endsWith("/config")) return json({ agents: [{ id: "support" }], defaultAgent: "support", maxMessageLength: 4000 });
      if (path.endsWith("/session")) return json({ visitorId: "visitor", token: "test", expiresAt: Date.now() + 86400000 });
      return json({ messages: [] });
    }));
    const el = document.createElement("dewee-chat") as DeweeChatElement;
    el.setAttribute("mode", "inline");
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
    document.body.appendChild(el);
    return el;
  }
  const foot = (el: DeweeChatElement) => el.shadowRoot!.querySelector<HTMLElement>(".foot")!;
  const brand = (el: DeweeChatElement) => foot(el).querySelector<HTMLAnchorElement>(".brand")!;
  const cta = (el: DeweeChatElement) => foot(el).querySelector<HTMLAnchorElement>(".brand-cta")!;
  const more = (el: DeweeChatElement) => foot(el).querySelector<HTMLElement>(".brand-more")!;
  const shownText = (el: DeweeChatElement) =>
    (foot(el).querySelector(".by")!.textContent! + brand(el).textContent! + (more(el).hidden ? "" : more(el).textContent!)).trim();

  it("keeps the default badge for an embed without the new attributes", () => {
    const el = mount({ locale: "en" });
    expect(foot(el).hidden).toBe(false);
    expect(shownText(el)).toBe("Powered by dewee");
    expect(more(el).hidden).toBe(true);
    expect(cta(el).textContent).toBe("");
    expect(brand(el).getAttribute("href")).toBe(DEFAULT_LINK);
    expect(brand(el).getAttribute("target")).toBe("_blank");
    expect(brand(el).getAttribute("rel")).toBe("noopener");
  });

  it("still hides the badge with hide-branding", () => {
    const el = mount({ "hide-branding": "", "branding-cta": "remix" });
    expect(foot(el).hidden).toBe(true);
  });

  it("builds the link from the attributes", () => {
    const el = mount({ "branding-href": "https://dewee.sh/blueprints", "blueprint-slug": "support-desk", "utm-source": "acme" });
    expect(brand(el).getAttribute("href")).toBe("https://dewee.sh/blueprints?utm_source=acme&utm_medium=widget&blueprint=support-desk");
  });

  it.each([["javascript:alert(document.cookie)"], ["https://evil.example/phish"], ["data:text/html,x"]])("never links to %s", (href) => {
    const el = mount({ "branding-href": href, "branding-cta": "try", "blueprint-slug": '"><img src=x onerror=alert(1)>', "utm-source": "x&y" });
    for (const link of [brand(el), cta(el)]) expect(link.getAttribute("href")).toBe(DEFAULT_LINK);
    expect(foot(el).querySelector("img")).toBeNull();
  });

  it.each([
    ["en", "remix", "Powered by dewee · Remix this workflow"],
    ["en", "try", "Powered by dewee · Try it yourself"],
    ["vi", "remix", "Vận hành bởi dewee · Tùy biến quy trình này"],
    ["vi", "try", "Vận hành bởi dewee · Tự mình dùng thử"],
  ])("shows the %s %s call to action", (locale, kind, text) => {
    const el = mount({ locale, "branding-cta": kind, "blueprint-slug": "support-desk" });
    expect(shownText(el)).toBe(text);
    expect(cta(el).getAttribute("href")).toBe(brand(el).getAttribute("href"));
    expect(cta(el).getAttribute("href")).toContain("blueprint=support-desk");
    expect(cta(el).getAttribute("rel")).toBe("noopener");
  });

  it("shows no call to action for an unknown value and never renders its text", () => {
    const el = mount({ "branding-cta": "<b>Click here</b>" });
    expect(more(el).hidden).toBe(true);
    expect(foot(el).textContent).not.toContain("Click here");
    expect(foot(el).querySelector("b")).toBeNull();
  });

  it("follows attribute and configure() changes", () => {
    const el = mount({ locale: "en" });
    el.setAttribute("branding-cta", "remix");
    el.setAttribute("utm-source", "playground");
    expect(shownText(el)).toBe("Powered by dewee · Remix this workflow");
    expect(brand(el).getAttribute("href")).toBe("https://dewee.sh/?utm_source=playground&utm_medium=widget");
    el.configure({ brandingCta: undefined, blueprintSlug: "crm-sync", locale: "vi" });
    el.removeAttribute("branding-cta");
    expect(shownText(el)).toBe("Vận hành bởi dewee");
    expect(brand(el).getAttribute("href")).toBe("https://dewee.sh/?utm_source=playground&utm_medium=widget&blueprint=crm-sync");
  });

  it("has every call to action in both languages", () => {
    for (const strings of [locales.en, locales.vi]) {
      expect(strings.poweredBy).toBeTruthy();
      expect(Object.keys(strings.brandingCta).sort()).toEqual(["remix", "try"]);
      for (const text of Object.values(strings.brandingCta)) expect(text.trim()).not.toBe("");
    }
    expect(locales.vi.brandingCta).not.toEqual(locales.en.brandingCta);
  });
});
