import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import config from "../../next.config";

it("serves the public landing at the root with a direct product sign-in link", async () => {
  expect(await config.rewrites?.()).toContainEqual({ source: "/", destination: "/marketing.html" });
  const landing = new DOMParser().parseFromString(readFileSync("public/marketing.html", "utf8"), "text/html");
  const link = landing.querySelector(".site-header a[href='/sign-in']");
  expect(link?.textContent).toBe("Sign in");
});

it("features the Chicago directory without promising live conditions or matchmaking", () => {
  const landing = new DOMParser().parseFromString(readFileSync("public/marketing.html", "utf8"), "text/html");
  const feature = landing.querySelector("#book #public-courts");
  expect(feature?.querySelector("a")?.getAttribute("href")).toBe("/public-courts");
  expect(feature?.textContent).toContain("capacity limits, and live conditions aren’t listed in Courtside yet");
  expect(feature?.textContent).toContain("Matchmaking by similar playstyle and UTR or Courtside Elo isn’t available yet");
});
