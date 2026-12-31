import type { sessions, users } from '../../generated/client';

const DEFAULT_COLOR = '#0A54FF';

function profileView(profile: unknown) {
  const p = (profile && typeof profile === 'object' ? profile : {}) as Record<string, unknown>;
  const text = (value: unknown, fallback: string) =>
    typeof value === 'string' && value ? value : fallback;
  return {
    icon: text(p.icon, 'cat'),
    primary: text(p.primary, DEFAULT_COLOR),
    secondary: text(p.secondary, DEFAULT_COLOR),
  };
}

export function userView(user: users) {
  return {
    id: user.id,
    key: user.key,
    ns: user.ns,
    nick: user.nick,
    profile: profileView(user.profile),
    perms: user.perms,
    created: user.created,
    seen: user.seen,
  };
}

export function sessionView(session: sessions) {
  return {
    id: session.id,
    user: session.user,
    created: session.created,
    seen: session.seen,
    expires: session.expires,
    device: session.device,
    agent: session.agent,
  };
}
