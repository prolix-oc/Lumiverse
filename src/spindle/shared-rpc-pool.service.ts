import {
  assertValidSharedRpcEndpoint,
  normalizeOwnedSharedRpcEndpoint,
  SHARED_RPC_ACCOUNT_REQUIRED,
} from "./shared-rpc";

type SharedRpcRequestHandler = (
  requesterExtensionId: string,
  effectivePermissions: readonly string[]
) => Promise<unknown>;
type SharedRpcPermissionResolver = (extensionIdentifier: string) => readonly string[];

export type SharedRpcEndpointPolicy = {
  requires?: readonly string[];
};

type NormalizedSharedRpcEndpointPolicy = {
  requiredPermissions: readonly string[];
};

/** Each worker host uses its own identity, derived from its installation. */
export type SharedRpcParticipant = Readonly<{ userId: string; identifier: string }>;

type SharedRpcEndpoint =
  | {
      mode: "sync";
      value: unknown;
    }
  | {
      mode: "request";
      handler: SharedRpcRequestHandler;
    };

type SharedRpcEndpointRecord = SharedRpcEndpoint & {
  owner: SharedRpcParticipant;
  policy: NormalizedSharedRpcEndpointPolicy | null;
};

const endpointsByUser = new Map<string, Map<string, SharedRpcEndpointRecord>>();

function requireAccount(participant: SharedRpcParticipant): string {
  if (typeof participant.userId !== "string" || !participant.userId.trim()) {
    throw new Error(SHARED_RPC_ACCOUNT_REQUIRED);
  }
  return participant.userId;
}

function normalizePolicy(policy?: SharedRpcEndpointPolicy): NormalizedSharedRpcEndpointPolicy | null {
  if (!policy || !Array.isArray(policy.requires)) return null;

  return {
    requiredPermissions: [...new Set(policy.requires.map((permission) => String(permission).trim()).filter(Boolean))].sort(),
  };
}

function publishEndpoint(
  owner: SharedRpcParticipant,
  endpoint: string,
  record: SharedRpcEndpoint,
  policy?: SharedRpcEndpointPolicy
): string {
  const userId = requireAccount(owner);
  const normalized = normalizeOwnedSharedRpcEndpoint(owner.identifier, endpoint);
  let endpoints = endpointsByUser.get(userId);
  if (!endpoints) {
    endpoints = new Map();
    endpointsByUser.set(userId, endpoints);
  }
  endpoints.set(normalized, { ...record, owner, policy: normalizePolicy(policy) });
  return normalized;
}

export function syncSharedRpcEndpoint(
  owner: SharedRpcParticipant,
  endpoint: string,
  value: unknown,
  policy?: SharedRpcEndpointPolicy
): string {
  return publishEndpoint(owner, endpoint, { mode: "sync", value }, policy);
}

export function registerSharedRpcRequestEndpoint(
  owner: SharedRpcParticipant,
  endpoint: string,
  handler: SharedRpcRequestHandler,
  policy?: SharedRpcEndpointPolicy
): string {
  return publishEndpoint(owner, endpoint, { mode: "request", handler }, policy);
}

export function unregisterSharedRpcEndpoint(owner: SharedRpcParticipant, endpoint: string): void {
  const userId = requireAccount(owner);
  const normalized = normalizeOwnedSharedRpcEndpoint(owner.identifier, endpoint);
  const endpoints = endpointsByUser.get(userId);
  if (endpoints?.get(normalized)?.owner !== owner) return;
  endpoints.delete(normalized);
  if (endpoints.size === 0) endpointsByUser.delete(userId);
}

export function unregisterSharedRpcEndpointsByOwner(owner: SharedRpcParticipant): void {
  const userId = requireAccount(owner);
  const endpoints = endpointsByUser.get(userId);
  if (!endpoints) return;
  for (const [endpoint, record] of endpoints) {
    if (record.owner === owner) endpoints.delete(endpoint);
  }
  if (endpoints.size === 0) endpointsByUser.delete(userId);
}

export async function readSharedRpcEndpoint(
  endpoint: string,
  requester: SharedRpcParticipant,
  getGrantedPermissions: SharedRpcPermissionResolver
): Promise<unknown> {
  const userId = requireAccount(requester);
  const normalized = assertValidSharedRpcEndpoint(endpoint);
  const record = endpointsByUser.get(userId)?.get(normalized);

  if (!record) {
    throw new Error(`Shared RPC endpoint "${normalized}" is not registered`);
  }

  const requesterExtensionId = requester.identifier;
  const effectivePermissions = resolveEffectiveHandlerPermissions(
    normalized,
    requesterExtensionId,
    record.owner.identifier,
    record.policy,
    getGrantedPermissions,
  );

  if (record.mode === "sync") {
    return record.value;
  }

  return await record.handler(requesterExtensionId, effectivePermissions);
}

function resolveEffectiveHandlerPermissions(
  endpoint: string,
  requesterExtensionId: string,
  ownerExtensionId: string,
  policy: NormalizedSharedRpcEndpointPolicy | null,
  getGrantedPermissions: SharedRpcPermissionResolver
): readonly string[] {
  const ownerPermissions = new Set(getGrantedPermissions(ownerExtensionId));
  const requiredPermissions = policy?.requiredPermissions ?? [...ownerPermissions].sort();
  if (requiredPermissions.length === 0) return requiredPermissions;

  const requesterPermissions = new Set(getGrantedPermissions(requesterExtensionId));
  const missingFromRequester = requiredPermissions.filter((permission) => !requesterPermissions.has(permission));
  const missingFromOwner = policy
    ? requiredPermissions.filter((permission) => !ownerPermissions.has(permission))
    : [];
  if (missingFromRequester.length === 0 && missingFromOwner.length === 0) return requiredPermissions;

  if (missingFromOwner.length > 0) {
    throw new Error(
      `Shared RPC endpoint "${endpoint}" requires owner "${ownerExtensionId}" permissions: ${missingFromOwner.join(", ")}`
    );
  }

  throw new Error(
    policy
      ? `Shared RPC endpoint "${endpoint}" requires requester "${requesterExtensionId}" permissions: ${missingFromRequester.join(", ")}`
      : `Shared RPC endpoint "${endpoint}" requires requester "${requesterExtensionId}" to inherit owner "${ownerExtensionId}" permissions: ${missingFromRequester.join(", ")}`
  );
}

export function resetSharedRpcPoolForTests(): void {
  endpointsByUser.clear();
}
