/**
 * Logging helpers. Rule for every log line in this project: only non-sensitive facts such as
 * a file id, a provider name, an HTTP status or an error class. Never tokens, keys, URLs
 * (they can carry tokens), questions, document text, answers or error messages.
 */

/** The error's class name ("TypeError", "TimeoutError"), or "unknown". Never its message. */
export function errorClass(error: unknown): string {
  return error instanceof Error && error.name ? error.name : 'unknown';
}
