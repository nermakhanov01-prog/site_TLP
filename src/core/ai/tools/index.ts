import type { AnyAITool } from "../types";
import { catalogTool } from "./catalog.tool";
import { contactsTool } from "./contacts.tool";
import { leadTool } from "./lead.tool";
import { orderTool } from "./order.tool";

export { catalogTool } from "./catalog.tool";
export { contactsTool } from "./contacts.tool";
export { leadTool } from "./lead.tool";
export { orderTool } from "./order.tool";

/**
 * Default list of business tools connected to the AI Core.
 * To add a new capability, create a file `my-feature.tool.ts` using `defineTool(...)`
 * and append it to `builtinTools` below (or call `aiCore.registerTool(myTool)` at runtime).
 */
export const builtinTools: AnyAITool[] = [
  catalogTool,
  leadTool,
  orderTool,
  contactsTool,
];
