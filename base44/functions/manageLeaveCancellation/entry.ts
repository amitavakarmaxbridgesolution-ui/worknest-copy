import { createClientFromRequest } from "npm:@base44/sdk@0.8.46";
import { secrets } from "base44:runtime";
import { respond } from "../../shared/caller.js";
import { handleManageLeaveCancellation } from "./handler.js";

export default async function (req: Request): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  return respond("manageLeaveCancellation", () => handleManageLeaveCancellation(createClientFromRequest(req), body, {
    // The app's public address, for links in emails. Never taken from the request,
    // which could otherwise be used to email someone a link to another site.
    appUrl: secrets.get("APP_URL"),
  }));
}
