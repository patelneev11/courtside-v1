import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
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
  const feature = landing.querySelector("#book #public-courts");
  expect(feature?.querySelector("h3")?.textContent).toBe("Public Courts & matchmaking.");
  expect(feature?.querySelector("#court-match-status")?.textContent).toBe("Showing 3 sample sessions.");
  expect(feature?.querySelector("#court-match-form")).not.toBeNull();
});

it("updates the sample cards immediately and restores them on reset", async () => {
  const landing = new DOMParser().parseFromString(readFileSync("public/marketing.html", "utf8"), "text/html");
  const feature = landing.querySelector("#public-courts")!;
  const demo = Array.from(landing.scripts).find((script) => script.textContent?.includes("function showMatches()"))!;
  document.body.append(feature);
  try {
    new Function(demo.textContent!)();
    const form = feature.querySelector("form")!;
    const court = form.elements.namedItem("court") as HTMLInputElement;
    const style = form.elements.namedItem("style") as HTMLSelectElement;
    const utr = form.elements.namedItem("utr") as HTMLInputElement;
    const elo = form.elements.namedItem("elo") as HTMLInputElement;
    const rows = () => Array.from(feature.querySelectorAll("#court-match-list li:not([hidden]) h4"), ({ textContent }) => textContent);
    court.value = "oz";
    court.dispatchEvent(new Event("input", { bubbles: true }));
    expect(rows()).toEqual(["Oz Park Tennis Courts", "Oz Park Tennis Courts"]);
    style.value = "baseliner";
    style.dispatchEvent(new Event("change", { bubbles: true }));
    expect(rows()).toEqual(["Oz Park Tennis Courts"]);
    utr.value = "7";
    utr.dispatchEvent(new Event("input", { bubbles: true }));
    expect(rows()).toEqual(["Oz Park Tennis Courts"]);
    elo.value = "1100";
    elo.dispatchEvent(new Event("input", { bubbles: true }));
    expect(rows()).toHaveLength(0);
    expect(feature.querySelector('[role="status"]')?.textContent).toContain("No sample sessions");
    form.reset();
    await Promise.resolve();
    expect(rows()).toHaveLength(3);
  } finally {
    feature.remove();
  }
});

it("starts all five pricing FAQs collapsed", () => {
  const landing = new DOMParser().parseFromString(readFileSync("public/marketing.html", "utf8"), "text/html");
  expect(landing.querySelectorAll("#pricing-faq details:not([open]) > summary .faq-mark")).toHaveLength(5);
  expect(landing.querySelectorAll("#pricing-faq details[open]")).toHaveLength(0);
});
