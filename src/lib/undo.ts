// Rust uses these leading sentences only after publication or an uncertain rollback.
export function undoFailure(error: unknown) {
  const message = String(error instanceof Error ? error.message : error);
  if (message.startsWith("Change committed.")) return { retry: false, message };
  if (message.startsWith("Check move state.")) return { retry: false, message };
  return { retry: true, message };
}
