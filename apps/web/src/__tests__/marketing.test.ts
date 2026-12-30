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

it("starts all five pricing FAQs collapsed", () => {
  const landing = new DOMParser().parseFromString(readFileSync("public/marketing.html", "utf8"), "text/html");
  expect(landing.querySelectorAll("#pricing-faq details:not([open]) > summary .faq-mark")).toHaveLength(5);
  expect(landing.querySelectorAll("#pricing-faq details[open]")).toHaveLength(0);
});
