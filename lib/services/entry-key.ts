import { HttpError } from "@/lib/security/errors";

export const USER_ID_PLACEHOLDER = "{userId}";

export const KEY_TEMPLATE_PRESETS = [
  "{userId}",
  "Player_{userId}",
  "User_{userId}",
];

export function buildEntryKey(template: string, userId: string): string {
  return template.split(USER_ID_PLACEHOLDER).join(userId);
}

export function validateTemplate(keyTemplate: string): string {
  const template = keyTemplate.trim();
  if (!template.includes(USER_ID_PLACEHOLDER) || template.length > 100) {
    throw new HttpError(
      400,
      `Key template must contain ${USER_ID_PLACEHOLDER} (max 100 characters)`
    );
  }
  return template;
}
