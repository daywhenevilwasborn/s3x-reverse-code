/**
 * Private notes are disclosed to the model only when the user's own message explicitly asks for
 * private/personal notes. The model cannot unlock them by itself (setting include_private alone is
 * not enough).
 */
const PRIVATE_INTENT = /(private|personal|приват|личн|скрыт|секретн|prywat|osobist)/iu;

export function userAskedForPrivate(userText: string): boolean {
  return PRIVATE_INTENT.test(userText);
}
