import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import config from "../../next.config";

it("serves the public landing at the root with a direct product sign-in link", async () => {
  expect(await config.rewrites?.()).toContainEqual({ source: "/", destination: "/marketing.html" });
  const landing = new DOMParser().parseFromString(readFileSync("public/marketing.html", "utf8"), "text/html");
  const link = landing.querySelector(".site-header a[href='/sign-in']");
  expect(link?.textContent).toBe("Sign in");
});

it("includes the reference’s labeled Public Courts matchmaking demo", () => {
  const landing = new DOMParser().parseFromString(readFileSync("public/marketing.html", "utf8"), "text/html");
  const feature = landing.querySelector("#book #public-courts");
  expect(feature?.querySelector("h3")?.textContent).toBe("Public Courts & matchmaking");
  expect(feature?.querySelector(".court-tag")?.textContent).toBe("Sample sessions");
  expect(feature?.querySelector("#court-match-form")).not.toBeNull();
});
