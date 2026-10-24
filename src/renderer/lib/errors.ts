import { DeskError, type ErrorIssue } from '@shared/ipc';
import { ru } from '../i18n/ru';

export function issueText(issue: ErrorIssue): string {
  return ru.validation[issue.message] ?? ru.validation[issue.code] ?? ru.validation['fallback']!;
}

/** One log-style line for any error. */
export function errorText(error: unknown): string {
  if (error instanceof DeskError) {
    if (error.code === 'VALIDATION' && error.issues?.length) {
      const fields = error.issues
        .slice(0, 3)
        .map((i) => (i.path ? `${i.path}: ${issueText(i)}` : issueText(i)))
        .join('; ');
      return ru.common.error(`${ru.errors['VALIDATION']} — ${fields}`);
    }
    const base = ru.errors[error.code] ?? error.code;
    return ru.common.error(error.message && error.code !== 'INTERNAL' ? `${base} (${error.message})` : base);
  }
  return ru.common.error(error instanceof Error ? error.message : String(error));
}

/** Field → message map for forms (`patch.name` and `name` both map to `name`). */
export function fieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof DeskError) || !error.issues) return {};
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const parts = issue.path.split('.').filter(Boolean);
    const field = parts[0] === 'patch' ? parts[1] : parts[0];
    if (field && !out[field]) out[field] = issueText(issue);
  }
  return out;
}
