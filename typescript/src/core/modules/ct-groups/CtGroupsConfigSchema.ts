import { z } from "zod";

/**
 * BACKEND CONFIG (timeout + username_field_name)
 */
const CredentialsConfigSchema = z.object({

  usernameFieldName: z.string().min(1),

  // password for the private decryption key - to be delivered as environment variable
  privateDecryptionKeyPassword: z.string().min(1),

  // The api token, delivered as environment variable - same as the main app config api token
  apiToken: z.string().min(1),

  // Path to the private decryption key file
  pathToPrivateDecryptionKey: z.string().refine(
    (val) => val.endsWith(".pem"),
    "privateDecryptionKeyPath must end with .pem"
  ),

  // Base URL of the ct-pass-store backend: https only, no query/fragment/userinfo, trailing slashes removed
  backendUrl: z.string().trim().superRefine((val, ctx) => {
    let url: URL;
    try {
      url = new URL(val);
    } catch {
      ctx.addIssue({ code: "custom", message: "backendUrl must be a valid URL" });
      return;
    }
    if (url.protocol !== "https:") {
      ctx.addIssue({ code: "custom", message: "backendUrl must use https" });
    }
    if (url.search !== "" || val.includes("?")) {
      ctx.addIssue({ code: "custom", message: "backendUrl must not contain a query" });
    }
    if (url.hash !== "" || val.includes("#")) {
      ctx.addIssue({ code: "custom", message: "backendUrl must not contain a fragment" });
    }
    if (url.username !== "" || url.password !== "") {
      ctx.addIssue({ code: "custom", message: "backendUrl must not contain a username or password" });
    }
  }).transform((val) => val.replace(/\/+$/, "")),

  // Client id of the machine client registered in the ct-pass-store backend
  machineClientId: z.string().regex(/^[a-z0-9-]{3,40}$/, "machineClientId must match ^[a-z0-9-]{3,40}$").default("ct-radius"),

  // Path to the machine client's (encrypted) private key
  pathToMachineClientKey: z.string().refine(
    (val) => val.endsWith(".pem"),
    "pathToMachineClientKey must end with .pem"
  ),

  // passphrase of the machine client key - to be delivered as environment variable
  machineClientKeyPassword: z.string().min(1)
});


/**
 * VLAN MAPPING SECTION (optional)
 */
const VlanMappingSchema = z.object({
  defaultVlan: z.number().int().nonnegative().optional(),

  assignments: z
    .array(
      z.object({
        group: z.number().int().nonnegative(),
        vlan: z.number().int().nonnegative()
      })
    )
    .optional(),

  assignmentsIfRequested: z
    .array(
      z.object({
        group: z.number().int().nonnegative(),
        vlan: z.number().int().nonnegative()
      })
    )
    .optional()
}).optional();



/**
 * FULL MODULE CONFIG (flattened)
 */
export const CtGroupsConfigSchema = z.object({
  // formerly basic.wifi_access_groups
  wifiAccessGroups: z.array(z.number().int().nonnegative()).default([]),

  // formerly basic.include_assignment_groups_in_access_groups
  includeAssignmentGroupsInAccessGroups: z.boolean().default(false),

  // formerly basic.path_to_cache_file
  pathToCacheFile: z.string().refine(
    (val) => val.endsWith(".sqlite"),
    "cachePath must end with .sqlite"
  ),

  // no longer used; accepted so old configs keep loading (the module logs a warning)
  cacheTimeout: z.number().int().nonnegative().optional(),

  // no longer used (a login never refreshes for an unknown name); accepted so old configs keep loading (warning)
  unknownNameSeconds: z.number().int().nonnegative().optional(),

  // a snapshot older than this triggers a refresh on the next login
  maxSnapshotAgeSeconds: z.number().int().nonnegative().default(3600),

  // new subobject
  credentials: CredentialsConfigSchema,

  // optional VLAN mapping block
  vlanMapping: VlanMappingSchema
});

export type CtGroupsConfig = z.infer<typeof CtGroupsConfigSchema>;
