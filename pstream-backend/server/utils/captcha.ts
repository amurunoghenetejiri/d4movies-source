import { recordCaptchaMetrics } from '~/utils/metrics';

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export function isCaptchaEnabled(): boolean {
  return process.env.CAPTCHA === 'true' && !!process.env.CAPTCHA_SECRET;
}

export async function verifyCaptcha(token: string | undefined, ip?: string): Promise<boolean> {
  if (!isCaptchaEnabled()) return true;
  if (!token) {
    recordCaptchaMetrics(false);
    return false;
  }

  const form = new FormData();
  form.append('secret', process.env.CAPTCHA_SECRET as string);
  form.append('response', token);
  if (ip) form.append('remoteip', ip);

  try {
    const res = await fetch(VERIFY_URL, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(10000),
    });
    const outcome = (await res.json()) as { success?: boolean };
    const passed = outcome.success === true;
    recordCaptchaMetrics(passed);
    return passed;
  } catch {
    recordCaptchaMetrics(false);
    return false;
  }
}
