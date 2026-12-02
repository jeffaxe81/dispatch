import type { CookieOptions, Request } from "express";

function isSecureRequest(req: Request) {
  // Only Express may interpret forwarding headers after trust proxy is configured.
  return req.secure || req.protocol === "https";
}

export function getSessionCookieOptions(
  req: Request
): Pick<CookieOptions, "domain" | "httpOnly" | "path" | "sameSite" | "secure"> {
  // The central and PWA use same-origin sessions. Keep the cookie host-only.
  // This candidate requires browser/iframe and real HTTPS acceptance before merge.
  return {
    httpOnly: true,
    path: "/",
    sameSite: "lax",
    secure: isSecureRequest(req),
  };
}
