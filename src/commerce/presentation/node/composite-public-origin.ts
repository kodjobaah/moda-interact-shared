import { isIP } from "node:net";
import { isPublicIpAddress } from "./network-policy.js";

export function configuredCompositeOrigin(value: string): string | null {
  try {
    const url = new URL(value),
      host = url.hostname.replace(/^\[|\]$/g, "");
    if (
      url.protocol !== "https:" ||
      value !== url.origin ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash ||
      host === "localhost" ||
      host.endsWith(".localhost") ||
      (isIP(host) && !isPublicIpAddress(host))
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}
