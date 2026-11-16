import { inject } from "vitest";
import { guardConsole, registerSecrets } from "./redact.js";
import { loadContractEnv, secretsOf } from "./setup.js";

// Setup file of every live test file: from here on, everything printed through console is redacted (token, host,
// backend URL, fixture names). The global setup has already checked the prerequisites.
const env = loadContractEnv();
registerSecrets(...secretsOf(env));
const { backendUrl } = inject("instance");
registerSecrets(backendUrl, new URL(backendUrl).host);
guardConsole();
