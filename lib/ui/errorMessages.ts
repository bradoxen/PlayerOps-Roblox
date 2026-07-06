/**
 * Presentational-only mapping of API error codes to human sentences.
 * Pure function, no imports. Each message says what happened, the likely
 * cause, and the next step.
 */

const CODE_MESSAGES: Record<string, string> = {
  ROBLOX_KEY_INVALID:
    "That API key was rejected by Roblox (401). Double-check you pasted the whole key, and that it hasn't expired or been revoked in Creator Hub.",
  ROBLOX_KEY_FORBIDDEN:
    "Roblox refused this request (403). The usual cause is a missing permission or IP restriction. Open your API key in Creator Hub and make sure DataStores has list, read, and update checked, this experience is in the allowed list, and this server's IP is allowed.",
  ENTRY_NOT_FOUND:
    "No save was found at that key. The key format may be different for this game — try the key search below.",
  SESSION_ACTIVE:
    "This player looks like they're in the game right now. Restores are blocked until they leave, so live progress can't be overwritten.",
  SESSION_UNKNOWN:
    "We couldn't confirm whether this player is online, so the restore is blocked to be safe. This can happen with Plain DataStores.",
  GAME_NOT_CONFIGURED:
    "This game hasn't finished setup. An owner needs to pick the player data store first.",
  REAUTH_REQUIRED:
    "For safety, please re-enter your password to continue.",
};

const GENERIC_MESSAGE = "Something went wrong. Please try again.";

/**
 * Turns an API error response into a friendly sentence. Prefers a known
 * mapping for the code, then the server's own message, then a generic line.
 */
export function friendlyError(
  body: { error?: string; code?: string } | null | undefined
): string {
  if (body?.code && CODE_MESSAGES[body.code]) {
    return CODE_MESSAGES[body.code];
  }
  return body?.error ?? GENERIC_MESSAGE;
}
