import { b64uDecode, b64uEncode } from "@/lib/crypto";
import { getAndroidBridge } from "@/lib/sound";

const MAX_CREDENTIAL_ID_BYTES = 1023;
const MIN_CHALLENGE_BYTES = 16;
const MAX_CHALLENGE_BYTES = 64;
const MAX_TIMEOUT_MS = 120_000;
const VALID_TRANSPORTS = new Set<AuthenticatorTransport>(["usb", "nfc", "ble", "internal", "hybrid"]);

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Некорректный ответ сервера WebAuthn: ${field}.`);
  }
  return value as Record<string, unknown>;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) {
    throw new Error(`Некорректный ответ сервера WebAuthn: ${field}.`);
  }
  return value;
}

function decodeBase64Url(value: unknown, field: string, minBytes: number, maxBytes: number): Uint8Array {
  const encoded = requiredString(value, field);
  let decoded: Uint8Array;
  try {
    decoded = b64uDecode(encoded);
  } catch {
    throw new Error(`Некорректное кодирование WebAuthn: ${field}.`);
  }
  if (decoded.length < minBytes || decoded.length > maxBytes || b64uEncode(decoded) !== encoded) {
    throw new Error(`Некорректная длина или кодирование WebAuthn: ${field}.`);
  }
  return decoded;
}

// Credential IDs already stored by older server versions may use padded standard base64 or
// non-canonical base64url trailing bits. Decode those legacy database values to bytes, then use
// canonical bytes for duplicate detection and WebAuthn. Challenges, user IDs and other protocol
// fields continue to require canonical base64url through decodeBase64Url.
function decodeCredentialDescriptorId(value: unknown, field: string): Uint8Array {
  const encoded = requiredString(value, field);
  if (encoded.length > 1364 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(encoded) || (/[+/]/.test(encoded) && /[-_]/.test(encoded))) {
    throw new Error(`Некорректное кодирование идентификатора Passkey: ${field}.`);
  }
  const unpadded = encoded.replace(/=+$/, "");
  const padding = encoded.length - unpadded.length;
  if (padding > 0 && (encoded.length % 4 !== 0 || padding !== (4 - (unpadded.length % 4)) % 4)) {
    throw new Error(`Некорректное дополнение идентификатора Passkey: ${field}.`);
  }
  let decoded: Uint8Array;
  try {
    decoded = b64uDecode(unpadded);
  } catch {
    throw new Error(`Некорректное кодирование идентификатора Passkey: ${field}.`);
  }
  if (decoded.length < 1 || decoded.length > MAX_CREDENTIAL_ID_BYTES) {
    throw new Error(`Некорректная длина идентификатора Passkey: ${field}.`);
  }
  return decoded;
}

function validateRPID(value: unknown, expectedRPID?: string): string {
  const rpId = requiredString(value, "rpId").toLowerCase();
  const currentHost = expectedRPID ?? (typeof window !== "undefined" ? window.location.hostname : undefined);
  if (!currentHost || rpId !== currentHost.toLowerCase()) {
    throw new Error("RP ID Passkey не совпадает с текущим доменом HyperCord.");
  }
  return rpId;
}

function parseCredentialDescriptors(
  value: unknown,
  field: string,
  allowEmpty: boolean,
): PublicKeyCredentialDescriptor[] {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) {
    throw new Error(`Сервер не вернул корректный список Passkey: ${field}.`);
  }
  const seen = new Set<string>();
  let firstInvalidDescriptorError: unknown;
  const descriptors = value.map((item, index) => {
    const descriptor: Record<string, unknown> = typeof item === "string"
      ? {type: "public-key", id: item}
      : asRecord(item, `${field}[${index}]`);
    if (descriptor.type !== "public-key") {
      throw new Error(`Некорректный тип Passkey: ${field}[${index}].`);
    }
    let id: Uint8Array;
    try {
      id = decodeCredentialDescriptorId(descriptor.id, `${field}[${index}].id`);
    } catch (error) {
      // Older databases accepted arbitrary credential-ID strings. An unusable legacy row must
      // not prevent the browser from offering other valid credentials for this account.
      firstInvalidDescriptorError ??= error;
      return null;
    }
    const canonicalId = b64uEncode(id);
    // Older databases may contain multiple textual encodings for the same credential ID.
    // Keep one descriptor so a single legacy alias cannot disable every other usable key.
    if (seen.has(canonicalId)) return null;
    seen.add(canonicalId);

    const result: PublicKeyCredentialDescriptor = {
      type: "public-key",
      id: id as unknown as BufferSource,
    };
    if (Array.isArray(descriptor.transports)) {
      const transports = descriptor.transports.filter(
        (transport): transport is AuthenticatorTransport =>
          typeof transport === "string" && VALID_TRANSPORTS.has(transport as AuthenticatorTransport),
      );
      if (transports.length > 0) result.transports = transports;
    }
    return result;
  }).filter((descriptor): descriptor is PublicKeyCredentialDescriptor => descriptor !== null);
  if (!allowEmpty && descriptors.length === 0) {
    if (firstInvalidDescriptorError instanceof Error) throw firstInvalidDescriptorError;
    throw new Error(`Сервер не вернул ни одного пригодного Passkey: ${field}.`);
  }
  return descriptors;
}

function parseTimeout(value: unknown): number {
  if (value === undefined || value === null) return MAX_TIMEOUT_MS;
  const timeout = Number(value);
  if (!Number.isSafeInteger(timeout) || timeout < 1_000 || timeout > MAX_TIMEOUT_MS) {
    throw new Error("Некорректный тайм-аут WebAuthn.");
  }
  return timeout;
}

export async function isWebAuthnAvailable(): Promise<boolean> {
  if (
    typeof window === "undefined" ||
    !window.isSecureContext ||
    typeof window.PublicKeyCredential === "undefined" ||
    typeof navigator === "undefined" ||
    typeof navigator.credentials?.get !== "function" ||
    typeof navigator.credentials?.create !== "function"
  ) {
    return false;
  }

  const android = getAndroidBridge();
  if (android) {
    try { return typeof android.isWebAuthnSupported === "function" && await android.isWebAuthnSupported() === true; }
    catch { return false; }
  }
  return true;
}

export function parsePasskeyCreationOptions(
  value: unknown,
  expectedRPID?: string,
): PublicKeyCredentialCreationOptions {
  const options = asRecord(value, "registration options");
  const rp = asRecord(options.rp, "rp");
  const user = asRecord(options.user, "user");
  const rpId = validateRPID(rp.id, expectedRPID);
  const challenge = decodeBase64Url(options.challenge, "challenge", MIN_CHALLENGE_BYTES, MAX_CHALLENGE_BYTES);
  const userId = decodeBase64Url(user.id, "user.id", 1, 64);
  const userName = requiredString(user.name, "user.name");
  const displayName = typeof user.displayName === "string" && user.displayName.length > 0
    ? user.displayName
    : userName;

  if (!Array.isArray(options.pubKeyCredParams) || options.pubKeyCredParams.length === 0 || options.pubKeyCredParams.length > 8) {
    throw new Error("Сервер не вернул поддерживаемые алгоритмы Passkey.");
  }
  const pubKeyCredParams = options.pubKeyCredParams.map((item, index) => {
    const parameter = asRecord(item, `pubKeyCredParams[${index}]`);
    const alg = Number(parameter.alg);
    if (parameter.type !== "public-key" || (alg !== -7 && alg !== -8)) {
      throw new Error(`Сервер вернул неподдерживаемый алгоритм Passkey: ${index}.`);
    }
    return { type: "public-key" as const, alg };
  });

  return {
    challenge: challenge as unknown as BufferSource,
    rp: { id: rpId, name: requiredString(rp.name, "rp.name") },
    user: {
      id: userId as unknown as BufferSource,
      name: userName,
      displayName,
    },
    pubKeyCredParams,
    excludeCredentials: parseCredentialDescriptors(
      options.excludeCredentials ?? options.exclude_credentials,
      "excludeCredentials",
      true,
    ),
    authenticatorSelection: {
      userVerification: "required",
      // Preserve the previous non-discoverable credential behavior. Requesting discoverable
      // credentials can replace an existing credential for the same RP/user on some authenticators
      // before the server has committed the new registration.
      residentKey: "discouraged",
    },
    attestation: "none",
    timeout: parseTimeout(options.timeout),
  };
}

export function parsePasskeyRequestOptions(
  value: unknown,
  expectedRPID?: string,
): PublicKeyCredentialRequestOptions {
  const options = asRecord(value, "authentication options");
  const rpId = validateRPID(options.rpId ?? options.rp_id, expectedRPID);
  const challenge = decodeBase64Url(options.challenge, "challenge", MIN_CHALLENGE_BYTES, MAX_CHALLENGE_BYTES);

  return {
    challenge: challenge as unknown as BufferSource,
    rpId,
    allowCredentials: parseCredentialDescriptors(
      options.allowCredentials ?? options.allow_credentials,
      "allowCredentials",
      false,
    ),
    userVerification: "required",
    timeout: parseTimeout(options.timeout),
  };
}
