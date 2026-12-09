import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';

import { ApiError } from './client';

/** A readable message for any error (API, network or unexpected). */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return 'Something went wrong. Please try again';
}

/**
 * Puts API field errors (`details[].path`) on the matching form fields (UI-05).
 * Returns true when at least one field got an error, so the caller can skip the toast.
 */
export function applyFieldErrors<T extends FieldValues>(
  error: unknown,
  setError: UseFormSetError<T>,
  knownFields: readonly string[],
): boolean {
  if (!(error instanceof ApiError) || !error.details.length) return false;
  let applied = false;
  for (const detail of error.details) {
    if (knownFields.some((field) => detail.path === field || detail.path.startsWith(`${field}.`))) {
      setError(detail.path as Path<T>, { type: 'server', message: detail.message });
      applied = true;
    }
  }
  return applied;
}
