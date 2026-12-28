// Log only non-sensitive facts (file id, provider, HTTP status, error class). Never tokens,
// URLs (they can carry tokens), questions, document text, answers or error messages.
export function errorClass(error: unknown): string {
  return error instanceof Error && error.name ? error.name : 'unknown';
}
