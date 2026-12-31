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
  assetInventoryClientsJson: process.env.ASSET_INVENTORY_CLIENTS_JSON ?? "",
  assetInventoryTimeoutMs: process.env.ASSET_INVENTORY_TIMEOUT_MS ?? "3000",
  assetInventoryOutboxEnabled: process.env.ASSET_INVENTORY_OUTBOX_ENABLED === "true",
  assetInventoryOutboxCredentialsJson: process.env.ASSET_INVENTORY_OUTBOX_CREDENTIALS_JSON ?? "",
  assetInventoryHomologationEnabled: process.env.ASSET_INVENTORY_HOMOLOGATION_ENABLED === "true",
  assetInventoryHomologationApiKey: process.env.ASSET_INVENTORY_HOMOLOGATION_API_KEY ?? "",
  assetInventoryHomologationMysqlUrl: process.env.DISPATCH_M15_HOMOLOGATION_MYSQL_URL ?? "",
  assetInventoryHomologationStatePath: process.env.ASSET_INVENTORY_HOMOLOGATION_STATE_PATH ?? "",
  alrtIngressMode: process.env.ALRT_INGRESS_MODE ?? "desativado",
  alrtIngressApiKey: process.env.ALRT_INGRESS_API_KEY ?? "",
  alrtIngressHmacSecret: process.env.ALRT_INGRESS_HMAC_SECRET ?? "",
  alrtIngressTimestampToleranceSeconds:
    process.env.ALRT_TIMESTAMP_TOLERANCE_SECONDS ?? "300",
  alrtIngressRateLimit: process.env.ALRT_RATE_LIMIT ?? "60",
  publicRestV1Enabled: process.env.AXE_PUBLIC_REST_V1_ENABLED === "true",
  publicRestV2MutationsEnabled: process.env.AXE_PUBLIC_REST_V2_MUTATIONS_ENABLED === "true",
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
    if (Buffer.byteLength(env.localAdminPassword, "utf8") < 12) errors.push("LOCAL_AUTH_BOOTSTRAP_PASSWORD deve ter ao menos 12 caracteres.");
    if (env.assetInventoryOutboxEnabled) errors.push("ASSET_INVENTORY_OUTBOX_ENABLED não pode ser true em produção.");
    if (env.assetInventoryHomologationEnabled) errors.push("ASSET_INVENTORY_HOMOLOGATION_ENABLED não pode ser true em produção.");
    if (env.publicRestV1Enabled) errors.push("AXE_PUBLIC_REST_V1_ENABLED não pode ser true em produção sem homologação e GO formal.");
    if (env.publicRestV2MutationsEnabled) errors.push("AXE_PUBLIC_REST_V2_MUTATIONS_ENABLED não pode ser true em produção sem homologação e GO formal.");
  }

  if (env.assetInventoryHomologationEnabled && Buffer.byteLength(env.assetInventoryHomologationApiKey, "utf8") < 24) {
    errors.push("ASSET_INVENTORY_HOMOLOGATION_API_KEY deve ter ao menos 24 bytes quando a homologação estiver habilitada.");
  }

  if (env.assetInventoryTimeoutMs && (!Number.isFinite(Number(env.assetInventoryTimeoutMs)) || Number(env.assetInventoryTimeoutMs) < 100)) {
    errors.push("ASSET_INVENTORY_TIMEOUT_MS deve ser um número maior ou igual a 100.");
  }

  if (errors.length > 0) {
    throw new Error(`Configuração insegura:\n- ${errors.join("\n- ")}`);
  }
}

