import { z } from 'zod';

// Resolves a userId to an email address through ugly.bot, for the framework's
// email test page. Returns null when the user has no address or the lookup fails.
const ResponseSchema = z.object({ email: z.string().nullish() });

function envVar(name: string): string {
  return process.env[name] ?? '';
}

export async function resolveUserEmail(userId: string): Promise<string | null> {
  const base = (envVar('PROXY_URL') || 'https://ugly.bot/v1/ai').replace(
    /\/ai\/?$/,
    '',
  );
  const token =
    envVar('EMAIL_PROXY_TOKEN') ||
    envVar('SEARCH_PROXY_TOKEN') ||
    envVar('AI_PROXY_TOKEN');
  const res = await fetch(`${base}/users/email`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: JSON.stringify({ userId }),
  });
  if (!res.ok) {
    console.error(`[reader] resolveUserEmail HTTP ${res.status} for ${userId}`);
    return null;
  }
  const data = ResponseSchema.parse(await res.json());
  return data.email ?? null;
}
