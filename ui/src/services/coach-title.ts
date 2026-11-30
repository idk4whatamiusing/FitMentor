export function getChatTitle(message: string): string {
  const fallback = message.slice(0, 40).trim() || "New Chat";
  const words = message
    .replace(/[\n"'.,!?]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5);
  if (words.length === 0) return "New Chat";
  const title = words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ")
    .slice(0, 40);
  return title || fallback;
}
