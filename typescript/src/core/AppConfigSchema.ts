import { z } from "zod";
import { moduleRegistry } from "./ModuleRegistry.js";

const allowedModules = Object.keys(moduleRegistry);

// One optional block per registered module (checked by the module itself); any other unknown key is an error (#10)
const moduleBlocks = Object.fromEntries(allowedModules.map((name) => [name, z.unknown().optional()]));

const BaseSchema = z.object({

  backendConfig: z.object({
    // Delivered as environment variables
    serverUrl: z.string()
      .url()
      .min(1)
      .refine((url) => url.startsWith("https://"), {
        message: "serverUrl must start with https://",
      }),

    // Delivered as environment variables
    apiToken: z.string().min(1),
  }),

  allowRequestedVlan: z.boolean(),
  vlanSeparator: z.string().min(1),
  // Session-Timeout of an accept: the device logs in again after it. 0: none (a guest's end date still counts)
  sessionTimeoutSeconds: z.number().int()
    .refine((s) => s === 0 || (s >= 900 && s <= 2_592_000), { message: "must be 0 (off) or between 900 and 2592000" })
    .default(14_400),
  modules: z.array(z.enum(allowedModules as [string, ...string[]])).min(0),
});

export const AppConfigSchema = BaseSchema.extend(moduleBlocks).strict();

/** The checked config; the module blocks stay `unknown` here and are checked by each module. */
export type AppConfig = z.infer<typeof BaseSchema> & { [moduleName: string]: unknown };
