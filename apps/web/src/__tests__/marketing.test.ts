import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import config from "../../next.config";

it("serves the public landing at the root with a direct product sign-in link", async () => {
  expect(await config.rewrites?.()).toContainEqual({ source: "/", destination: "/marketing.html" });
  const landing = new DOMParser().parseFromString(readFileSync("public/marketing.html", "utf8"), "text/html");
  const links = landing.querySelectorAll(".site-header a[href='/sign-in']");
  expect(links).toHaveLength(1);
  expect(links[0]?.textContent?.trim()).toBe("Get on court");
  expect(landing.querySelector(".site-header .site-signin")).toBeNull();
});

it("includes the reference’s labeled Public Courts matchmaking demo", () => {
  const landing = new DOMParser().parseFromString(readFileSync("public/marketing.html", "utf8"), "text/html");
  const feature = landing.querySelector("#play #public-courts");
  expect(feature?.querySelector("h3")?.textContent).toBe("Public Courts & matchmaking.");
  expect(feature?.textContent).toContain("Interactive Chicago preview");
  expect(feature?.textContent).toContain("not live court or player data");
  expect(feature?.querySelector("#court-match-status")?.textContent).toBe("Showing 6 sample sessions.");
  expect(feature?.querySelector("#court-match-form")).not.toBeNull();
});

it.each([200, 401, 503])("uses the verified session to select the landing CTA (HTTP %s)", async (status) => {
  const landing = new DOMParser().parseFromString(readFileSync("public/marketing.html", "utf8"), "text/html");
  const cta = landing.querySelector<HTMLAnchorElement>(".nav-cta")!;
  const session = Array.from(landing.scripts).find((script) => script.textContent?.includes("/auth/session"))!;
  expect(Array.from(landing.scripts).find((script) => script.textContent?.includes("const plan ="))?.textContent)
    .toContain('href="/sign-in">${cta}');
  const pricing = document.createElement("div");
  pricing.id = "pricing-demo";
  pricing.innerHTML = '<article class="plan"><a href="/sign-in">Start free trial</a></article>';
  const fetchSession = vi.fn().mockResolvedValue(new Response(null, { status }));
  document.body.append(cta, pricing);
  try {
    new Function("fetch", session.textContent!)(fetchSession);
    await Promise.resolve();
    expect(fetchSession).toHaveBeenCalledWith("/api/v1/auth/session", { cache: "no-store" });
    expect(cta.getAttribute("href")).toBe(status === 200 ? "/home" : "/sign-in");
    expect(pricing.querySelector("a")?.getAttribute("href")).toBe(status === 200 ? "/home" : "/sign-in");
    expect(cta.textContent?.trim()).toBe(status === 200 ? "Open App" : "Get on court");
  } finally {
    cta.remove();
    pricing.remove();
  }
});

it("updates the sample cards immediately and restores them on reset", async () => {
  const landing = new DOMParser().parseFromString(readFileSync("public/marketing.html", "utf8"), "text/html");
  const feature = landing.querySelector("#public-courts")!;
  const demo = Array.from(landing.scripts).find((script) => script.textContent?.includes("function filterMatches()"))!;
  document.body.append(feature);
  try {
    new Function(demo.textContent!)();
    const form = feature.querySelector("form")!;
    const surface = form.elements.namedItem("surface") as HTMLSelectElement;
    const style = form.elements.namedItem("style") as HTMLSelectElement;
    const utr = form.elements.namedItem("utr") as HTMLInputElement;
    const elo = form.elements.namedItem("elo") as HTMLInputElement;
    const rows = () => Array.from(feature.querySelectorAll("#court-match-list li:not([hidden]) h4"), ({ textContent }) => textContent);
    surface.value = "clay";
    surface.dispatchEvent(new Event("input", { bubbles: true }));
    expect(rows()).toEqual(["Diversey Tennis Center"]);
    style.value = "counterpuncher";
    style.dispatchEvent(new Event("change", { bubbles: true }));
    expect(rows()).toEqual(["Diversey Tennis Center"]);
    utr.value = "7";
    utr.dispatchEvent(new Event("input", { bubbles: true }));
    expect(rows()).toEqual(["Diversey Tennis Center"]);
    elo.value = "1100";
    elo.dispatchEvent(new Event("input", { bubbles: true }));
    expect(rows()).toHaveLength(0);
    expect(feature.querySelector('[role="status"]')?.textContent).toContain("No sample sessions");
    form.reset();
    await Promise.resolve();
    expect(rows()).toHaveLength(6);
  } finally {
    feature.remove();
  }
});

it("starts all five pricing FAQs collapsed and toggles the controlled answer", () => {
  const landing = new DOMParser().parseFromString(readFileSync("public/marketing.html", "utf8"), "text/html");
  const faq = landing.querySelector("#pricing-faq")!;
  const script = Array.from(landing.scripts).find((tag) => tag.textContent?.includes("#pricing-faq button"))!;
  document.body.append(faq);
  try {
    new Function(script.textContent!)();
    const buttons = faq.querySelectorAll<HTMLButtonElement>("h4 > button[aria-expanded='false']");
    expect(buttons).toHaveLength(5);
    for (const button of buttons) {
      expect(button.querySelector(".faq-mark")).not.toBeNull();
      const answer = document.getElementById(button.getAttribute("aria-controls")!);
      expect(answer?.hidden).toBe(true);
      button.click();
      expect(button.getAttribute("aria-expanded")).toBe("true");
      expect(answer?.hidden).toBe(false);
      button.click();
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(answer?.hidden).toBe(true);
    }
  } finally {
    faq.remove();
  }
});
