import { decryptSecret } from "@/lib/security/crypto";
import { RobloxOpenCloudClient } from "./client";

/**
 * The only place a stored API key is decrypted: inside lib/roblox, at call
 * time, once per HTTP attempt. The plaintext exists only inside the
 * getDecryptedKey closure and the request-local scope in the client.
 */
export function createClientForGame(game: {
  universeId: bigint | string;
  encryptedApiKey: string;
}): RobloxOpenCloudClient {
  return new RobloxOpenCloudClient({
    universeId: game.universeId,
    getDecryptedKey: () => decryptSecret(game.encryptedApiKey),
  });
}
