export const ENV = {
  appId: process.env.VITE_APP_ID ?? "",
  cookieSecret: process.env.JWT_SECRET ?? "",
  databaseUrl: process.env.DATABASE_URL ?? "",
  oAuthServerUrl: process.env.OAUTH_SERVER_URL ?? "",
  oAuthPortalUrl: process.env.VITE_OAUTH_PORTAL_URL ?? "",
  ownerOpenId: process.env.OWNER_OPEN_ID ?? "",
  localAdminUsername: process.env.LOCAL_AUTH_BOOTSTRAP_USERNAME ?? "",
  localAdminPassword: process.env.LOCAL_AUTH_BOOTSTRAP_PASSWORD ?? "",
  isProduction: process.env.NODE_ENV === "production",
  forgeApiUrl: process.env.BUILT_IN_FORGE_API_URL ?? "",
  forgeApiKey: process.env.BUILT_IN_FORGE_API_KEY ?? "",
  storageHealthcheckKey: process.env.STORAGE_HEALTHCHECK_KEY ?? "",
  assetInventoryBaseUrl: process.env.ASSET_INVENTORY_BASE_URL ?? "",
  assetInventoryWebUrl: process.env.ASSET_INVENTORY_WEB_URL ?? "",
  assetInventoryTenantId: process.env.ASSET_INVENTORY_TENANT_ID ?? "",
  assetInventoryTimeoutMs: process.env.ASSET_INVENTORY_TIMEOUT_MS ?? "3000",
  assetInventoryHomologationEnabled: process.env.ASSET_INVENTORY_HOMOLOGATION_ENABLED === "true",
  assetInventoryHomologationApiKey: process.env.ASSET_INVENTORY_HOMOLOGATION_API_KEY ?? "",
  alrtIngressMode: process.env.ALRT_INGRESS_MODE ?? "desativado",
  alrtIngressApiKey: process.env.ALRT_INGRESS_API_KEY ?? "",
  alrtIngressHmacSecret: process.env.ALRT_INGRESS_HMAC_SECRET ?? "",
  alrtIngressTimestampToleranceSeconds:
    process.env.ALRT_TIMESTAMP_TOLERANCE_SECONDS ?? "300",
  alrtIngressRateLimit: process.env.ALRT_RATE_LIMIT ?? "60",
  trustProxy: process.env.TRUST_PROXY === "true",
};

type RuntimeEnv = typeof ENV;

const insecureSecretValues = new Set([
  "altere-esta-chave-antes-de-expor-o-ambiente",
  "troque-por-um-segredo-longo-e-aleatorio",
]);

function hasSufficientSessionSecret(secret: string) {
  if (Buffer.byteLength(secret, "utf8") >= 32) return true;
  if (Buffer.byteLength(secret, "utf8") < 20) return false;
  const characterClasses = [/[a-z]/.test(secret), /[A-Z]/.test(secret), /\d/.test(secret), /[^A-Za-z0-9]/.test(secret)].filter(Boolean).length;
  return characterClasses >= 3;
}

export function validateRuntimeEnv(env: RuntimeEnv = ENV) {
  const errors: string[] = [];

  if (
    !hasSufficientSessionSecret(env.cookieSecret) ||
    insecureSecretValues.has(env.cookieSecret)
  ) {
    errors.push(
      "JWT_SECRET deve conter ao menos 32 bytes aleatórios ou 20 caracteres com três classes distintas, e não pode usar o valor de exemplo.",
    );
  }

  if (env.isProduction) {
    if (!env.databaseUrl) errors.push("DATABASE_URL é obrigatória em produção.");
    if (!/^[a-z0-9._-]{3,64}$/i.test(env.localAdminUsername)) errors.push("LOCAL_AUTH_BOOTSTRAP_USERNAME deve ter entre 3 e 64 caracteres alfanuméricos, ponto, hífen ou sublinhado.");
    if (env.localAdminPassword.length < 12 || env.localAdminPassword.length > 256) errors.push("LOCAL_AUTH_BOOTSTRAP_PASSWORD deve ter entre 12 e 256 caracteres.");
    if (env.assetInventoryHomologationEnabled) errors.push("ASSET_INVENTORY_HOMOLOGATION_ENABLED não pode ser true em produção.");
  }

  if (env.assetInventoryHomologationEnabled && Buffer.byteLength(env.assetInventoryHomologationApiKey, "utf8") < 24) {
    errors.push("ASSET_INVENTORY_HOMOLOGATION_API_KEY deve ter ao menos 24 bytes quando a homologação estiver habilitada.");
  }

  if (!Number.isSafeInteger(Number(env.assetInventoryTimeoutMs)) || Number(env.assetInventoryTimeoutMs) < 100 || Number(env.assetInventoryTimeoutMs) > 2_147_483_647) {
    errors.push("ASSET_INVENTORY_TIMEOUT_MS deve ser um inteiro entre 100 e 2147483647.");
  }

  if (errors.length > 0) {
    throw new Error(`Configuração insegura:\n- ${errors.join("\n- ")}`);
  }
}
