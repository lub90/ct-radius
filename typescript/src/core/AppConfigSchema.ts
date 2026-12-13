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
  modules: z.array(z.enum(allowedModules as [string, ...string[]])).min(0),
});

export const AppConfigSchema = BaseSchema.extend(moduleBlocks).strict();

/** The checked config; the module blocks stay `unknown` here and are checked by each module. */
export type AppConfig = z.infer<typeof BaseSchema> & { [moduleName: string]: unknown };
