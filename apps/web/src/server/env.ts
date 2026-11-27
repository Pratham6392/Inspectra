import "server-only";
import { parseEnv, webEnvSchema } from "@inspectra/config";

export const env = parseEnv(webEnvSchema);
