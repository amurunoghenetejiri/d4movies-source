import { useAuth } from '~/utils/auth';
import { z } from 'zod';
import { scopedLogger } from '~/utils/logger';
import { prisma } from '~/utils/prisma';

const log = scopedLogger('user-settings');

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const palette = { primary: z.string(), secondary: z.string(), tertiary: z.string() };

const customThemeSchema = z.object({
  active: z.object(palette).optional(),
  saved: z
    .array(
      z.object({
        id: z.string().transform(val => val.replace(/[^a-zA-Z0-9-]/g, '')),
        name: z.string(),
        ...palette,
        main: hex.optional(),
        side: hex.optional(),
        third: hex.optional(),
      })
    )
    .max(30)
    .optional(),
  hidden: z.array(z.string()).optional(),
});

const segColorsSchema = z.object({
  intro: z.string(),
  recap: z.string(),
  credits: z.string(),
  preview: z.string(),
});

const subtitleStyleSchema = z.object({
  color: hex,
  size: z.number().min(0.01).max(10),
  shade: z.number().min(0).max(1),
  blur: z.number().min(0).max(1),
  blurred: z.boolean(),
  rounding: z.number().min(0).max(16),
  weight: z.number().min(100).max(900),
  position: z.number().min(0).max(100),
  style: z.string().max(32),
  border: z.number().min(0).max(10),
  leading: z.number().min(0.5).max(5).optional(),
  tracking: z.number().min(-5).max(20).optional(),
});

const partyOverlaySchema = z.object({
  corner: z.enum(['top-left', 'top-right', 'bottom-left', 'bottom-right']),
  opacity: z.number().min(0).max(100),
  scale: z.number().min(50).max(150),
  blur: z.boolean(),
  intensity: z.number().min(0).max(100),
  accent: z.string().max(32),
  code: z.boolean(),
  viewers: z.boolean(),
  sync: z.boolean(),
  fading: z.boolean(),
  status: z.boolean().optional(),
});

const soundSchema = z.object({
  voice: z.number().min(0).max(12),
  bass: z.number().min(-12).max(12),
  treble: z.number().min(-12).max(12),
  compression: z.number().min(0).max(100),
});

const scaleSchema = z.object({
  stretch: z.boolean(),
  zoom: z.number().min(100).max(200),
  x: z.number().min(-50).max(50),
  y: z.number().min(-50).max(50),
});

type FieldSpec = [string, z.ZodTypeAny, unknown];

const text = z.string().nullable().optional();
const flag = z.boolean().optional();
const list = z.array(z.string()).nullable().optional();
const json = (schema: z.ZodTypeAny) => schema.nullable().optional();

const FIELDS: FieldSpec[] = [
  ['theme', text, null],
  ['customTheme', json(customThemeSchema), null],
  ['language', z.string().optional(), 'en'],
  ['region', z.string().max(16).nullable().optional(), null],
  ['subLang', text, null],
  ['subtitleStyle', json(subtitleStyleSchema), null],
  ['audioLang', text, null],
  ['proxies', list, []],
  ['proxyTmdb', flag, false],
  ['tidbKey', text, null],
  ['wyzieKey', text, null],
  ['autoplay', flag, true],
  ['carousel', flag, true],
  ['detailsModal', flag, false],
  ['discover', flag, true],
  ['featured', flag, false],
  ['logos', flag, true],
  ['hideBlank', flag, true],
  ['skipCredits', flag, true],
  ['thumbnails', flag, false],
  ['minimalCards', flag, false],
  ['compactEpisodes', flag, false],
  ['widescreen', flag, false],
  ['lowPerf', flag, false],
  ['homeOrder', list, []],
  ['sourceOrder', list, []],
  ['offSources', list, []],
  ['orderSources', flag, false],
  ['manualSource', flag, false],
  ['lastSource', text, null],
  ['stickySource', flag, true],
  ['qualityFilter', flag, false],
  ['qualityLimit', z.string().max(16).optional(), '1080'],
  ['dub', z.string().max(16).nullable().optional(), null],
  ['ageFilter', flag, true],
  ['ageLimit', z.string().max(16).optional(), '18+'],
  ['autoResume', flag, true],
  ['dblSeek', flag, false],
  ['holdBoost', flag, true],
  ['pauseOverlay', flag, false],
  ['autoSkip', flag, false],
  ['segMarkers', flag, false],
  ['segColors', json(segColorsSchema), null],
  ['nativeSubs', flag, false],
  ['adFilter', flag, true],
  ['fixSpelling', flag, true],
  ['shortcuts', json(z.record(z.string(), z.any())), null],
  ['gamepad', flag, false],
  ['gamepadMap', json(z.record(z.string(), z.string())), null],
  ['brightness', z.number().optional(), 100],
  ['contrast', z.number().optional(), 100],
  ['saturation', z.number().optional(), 100],
  ['hue', z.number().optional(), 0],
  ['boost', z.number().optional(), 100],
  ['sound', json(soundSchema), null],
  ['scale', json(scaleSchema), null],
  ['sleep', z.number().min(15).max(95).optional(), 30],
  ['partyOverlay', json(partyOverlaySchema), null],
];

const userSettingsSchema = z.object(
  Object.fromEntries(FIELDS.map(([column, type]) => [column, type]))
);

type Body = Record<string, unknown>;

function toResponse(userId: string, settings: Record<string, any> | null) {
  const out: Record<string, unknown> = { id: userId };
  for (const [column, type] of FIELDS) {
    const stored = settings?.[column];
    if (stored === null || stored === undefined) continue;
    if (Array.isArray(stored) && stored.length === 0) continue;
    if (!type.safeParse(stored).success) continue;
    out[column] = stored;
  }
  return out;
}

export default defineEventHandler(async event => {
  const userId = event.context.params?.id;

  const session = await useAuth().getCurrentSession();

  if (session.user !== userId) {
    throw createError({
      statusCode: 403,
      message: 'permission denied',
    });
  }

  const user = await prisma.users.findUnique({
    where: { id: userId },
    select: { id: true },
  });

  if (!user) {
    throw createError({
      statusCode: 404,
      message: 'user not found',
    });
  }

  if (event.method === 'GET') {
    try {
      const settings = await prisma.settings.findUnique({ where: { id: userId } });
      return toResponse(userId!, settings);
    } catch (error) {
      log.error('Failed to get user settings', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw createError({
        statusCode: 500,
        message: 'failed to get user settings',
        data: { cause: error instanceof Error ? error.message : 'Unknown error' },
      });
    }
  }

  if (event.method === 'PUT') {
    try {
      const body: Body = await readBody(event);
      log.info('Updating user settings', { userId });

      const parsed = userSettingsSchema.parse(body) as Body;

      const createData: Record<string, unknown> = {};
      const updateData: Record<string, unknown> = {};
      for (const [column, , fallback] of FIELDS) {
        const value = parsed[column] ?? fallback;
        createData[column] = value;
        if (Object.prototype.hasOwnProperty.call(body, column)) updateData[column] = value;
      }

      const settings = await prisma.settings.upsert({
        where: { id: userId },
        update: updateData,
        create: { id: userId!, ...(createData as any) },
      });

      return toResponse(userId!, settings);
    } catch (error) {
      log.error('Failed to update user settings', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });

      if (error instanceof z.ZodError) {
        throw createError({
          statusCode: 400,
          message: 'invalid settings data',
          data: { cause: error.issues },
        });
      }

      throw createError({
        statusCode: 500,
        message: 'failed to update settings',
        data: {
          cause: error instanceof Error ? error.message : 'Unknown error',
        },
      });
    }
  }

  throw createError({
    statusCode: 405,
    message: 'method not allowed',
  });
});
