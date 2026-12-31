import { createClientFromRequest } from "npm:@base44/sdk@0.8.46";
import { respond } from "../../shared/caller.js";
import { handleGetLeaveApprovers } from "./handler.js";

export default async function (req: Request): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  return respond("getLeaveApprovers", () => handleGetLeaveApprovers(createClientFromRequest(req), body));
}
