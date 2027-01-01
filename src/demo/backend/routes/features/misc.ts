import QRCode from "qrcode";
import { del, get, HttpError, post } from "../../router";
import { collection, value } from "../../store";
import { isRecording } from "../../recording";
import { adminSetting } from "../plugins";

// Small plugins whose screens only need a few answers to look alive.

// TOTP: any six digits are accepted.
const totp = value("totp-enrolled", () => false);
const SECRET = "JBSWY3DPEHPK3PXP";
get("/plugin-api/totp/status", () => ({ enabled: totp.get() }));
post("/plugin-api/totp/setup", async () => ({
  secret: SECRET,
  qr_code: await QRCode.toDataURL(
    `otpauth://totp/Termix%20Demo:demo?secret=${SECRET}&issuer=Termix%20Demo`,
  ),
}));
post("/plugin-api/totp/enable", (req) => {
  const code = String(
    (req.body as { totp_code?: string; code?: string })?.totp_code ??
      (req.body as { code?: string })?.code ??
      "",
  );
  if (!/^\d{6}$/.test(code))
    throw new HttpError(401, { error: "Invalid TOTP code" });
  totp.set(true);
  return {
    message: "TOTP enabled successfully",
    backup_codes: [
      "8F2A-1C9E",
      "4D77-B0A2",
      "91C3-5E68",
      "0B4F-D21A",
      "7E19-AC03",
      "C5D0-3F84",
    ],
  };
});
post("/plugin-api/totp/disable", () => {
  totp.set(false);
  return { message: "TOTP disabled successfully" };
});
post("/plugin-api/totp/backup-codes", () => ({
  backup_codes: [
    "2A6B-91DE",
    "F0C3-7B21",
    "58E4-0A9F",
    "D7B1-C366",
    "3C08-E5A4",
    "A91F-24D7",
  ],
}));

// Passkeys: one saved key so the list is not empty.
const passkeys = collection("passkeys", () => [
  {
    id: 1,
    name: "YubiKey 5C",
    deviceType: "multiDevice",
    backedUp: false,
    transports: ["usb", "nfc"],
    createdAt: new Date(Date.now() - 50 * 864e5).toISOString(),
    lastUsedAt: new Date(Date.now() - 2 * 864e5).toISOString(),
  },
]);
get("/plugin-api/webauthn/second-factor", () => ({ enabled: false, keys: 0 }));
get("/plugin-api/sso/providers", () => ({
  providers: [],
  newRedirectUri: new URL("plugin-api/sso/callback", document.baseURI).href,
}));
get("/plugin-api/sso/links", () => ({ allowed: false, providers: [] }));
get("/plugin-api/webauthn/credentials", () => ({
  credentials: passkeys.all(),
}));
del("/plugin-api/webauthn/credentials/:id", (req) => {
  passkeys.remove(req.params.id);
  return { success: true };
});
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

// Recordings use a virtual authenticator, so adding a key works there. The
// public demo would save a real passkey on the visitor's device, so not there.
const STEPS = "/plugins/webauthn/passkey-steps";
const newKeyName = value("passkey-step-name", () => "Passkey");

post(`${STEPS}/register/options`, (req) => {
  if (!isRecording()) {
    throw new HttpError(400, {
      error: "Passkeys cannot be added in the demo.",
    });
  }
  const { extra } = (req.body ?? {}) as {
    extra?: { name?: string; userVerification?: string };
  };
  newKeyName.set(extra?.name || "Passkey");
  return {
    ticket: `ticket-${Date.now()}`,
    type: "create",
    publicKey: {
      challenge: b64url(crypto.getRandomValues(new Uint8Array(32))),
      rp: { name: "Termix", id: location.hostname },
      user: {
        id: b64url(new TextEncoder().encode("demo-user")),
        name: "demo",
        displayName: "demo",
      },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      timeout: 60000,
      attestation: "none",
      excludeCredentials: [],
      authenticatorSelection: {
        residentKey: "preferred",
        userVerification: extra?.userVerification ?? "preferred",
      },
    },
  };
});
post(`${STEPS}/register/finish`, () => {
  passkeys.insert({
    id: passkeys.nextId(),
    name: newKeyName.get(),
    deviceType: "singleDevice",
    backedUp: false,
    transports: ["usb"],
    createdAt: new Date().toISOString(),
    lastUsedAt: new Date().toISOString(),
  });
  return { ok: true };
});
// Usage statistics. Nothing is sent from the demo; the preview is a sample.
const telemetryOn = () => adminSetting("telemetry", "enabled") === true;
get("/plugin-api/telemetry/usage/config", () => ({ track: false }));
get("/plugin-api/telemetry/status", () => ({
  enabled: telemetryOn(),
  locked: false,
  instanceId: null,
  lastSentAt: null,
  lastError: null,
  nextDueAt: null,
}));
get("/plugin-api/telemetry/preview", () => ({
  event: "instance_heartbeat",
  distinct_id: "00000000-0000-4000-8000-000000000000",
  properties: {
    version: "27.1.0",
    user_count: 1,
    host_count: 16,
    os: "linux",
    arch: "x64",
    db_dialect: "sqlite",
    deployment: "docker",
    features_opened: ["file-manager", "ssh-terminal"],
    plugins_enabled: [],
    plugin_count: 0,
  },
}));
post("/plugin-api/telemetry/send", () => ({ sent: false }));

get("/plugin-api/classic-layout/interface-defaults", () => ({
  everyone: null,
  roles: {},
}));

post("/plugin-api/wake-on-lan/host/:id/wake", () => ({ success: true }));
