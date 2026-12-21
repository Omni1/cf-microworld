export interface NotifyEnv {
  REPORT_WEBHOOK?: string;
  TG_BOT_TOKEN?: string;
  TG_CHAT_ID?: string;
}

export async function sendNotify(env: NotifyEnv, text: string): Promise<void> {
  const clean = text.slice(0, 4000);

  if (env.TG_BOT_TOKEN && env.TG_CHAT_ID) {
    const url = 'https://api.telegram.org/bot' + env.TG_BOT_TOKEN + '/sendMessage';
    await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: env.TG_CHAT_ID,
        text: clean,
        disable_web_page_preview: true,
      }),
    }).catch(() => {});
  }

  if (env.REPORT_WEBHOOK) {
    await fetch(env.REPORT_WEBHOOK, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: clean }),
    }).catch(() => {});
  }
}
