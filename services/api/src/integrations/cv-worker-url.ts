import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { ProviderError } from "@courtside/ai-coach";

const loopback = new Set(["localhost", "127.0.0.1", "::1"]);
const blocked = new BlockList();
for (const [ip, width] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) blocked.addSubnet(ip, width);
for (const [ip, width] of [
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20],
] as const) blocked.addSubnet(ip, width, "ipv6");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

function permitted(ip: string, local: boolean) {
  if (local) return ip === "127.0.0.1" || ip === "::1";
  if (isIP(ip) === 4) return !blocked.check(ip);
  return isIP(ip) === 6 && globalV6.check(ip, "ipv6") && !blocked.check(ip, "ipv6");
}

export function cvWorkerTarget(value: string, allowedHosts?: string) {
  const url = URL.parse(value);
  const hostname = url?.hostname.replace(/^\[|\]$/g, "");
  const local = hostname !== undefined && loopback.has(hostname);
  const allowlist = allowedHosts?.split(",").map((name) => name.trim().toLowerCase()).filter(Boolean);
  if (!url || !hostname || !(url.protocol === "https:" || (local && url.protocol === "http:")) ||
      url.username || url.password || url.href.includes("?") || url.href.includes("#") ||
      (isIP(hostname) && !permitted(hostname, local)) ||
      (!local && !allowlist?.includes(url.hostname))) {
    throw new Error("Invalid or unapproved AI_COACH_CV_WORKER_URL");
  }
  url.pathname = url.pathname.replace(/\/+$/, "") + "/analyze";
  const resolve = async () => {
    const addresses = await lookup(hostname, { all: true });
    if (!addresses.length || addresses.some(({ address }) => !permitted(address, local))) {
      throw new ProviderError("cv_worker_address_not_allowed", false);
    }
    return addresses[0];
  };
  return { url, resolve };
}
