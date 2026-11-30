export async function notifyTelegramOptional(
  lines: string[]
): Promise<boolean> {
  const token = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || "").trim();
  if (!token || !chatId) return false;

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: lines.join("\n").slice(0, 3800),
      }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      console.error("[telegram-notify]", res.status);
      return false;
    }
    return true;
  } catch (error) {
    console.error("[telegram-notify]", error);
    return false;
  }
}
