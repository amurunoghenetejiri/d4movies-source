import { userView } from '~/utils/views';
import { useAuth } from '~/utils/auth';
import { z } from 'zod';
import { scopedLogger } from '~/utils/logger';

const log = scopedLogger('user-profile');

const userProfileSchema = z.object({
  profile: z
    .object({
      icon: z.string(),
      primary: z.string(),
      secondary: z.string(),
    })
    .optional(),
  nick: z.string().min(1).max(255).optional(),
});

export default defineEventHandler(async event => {
  const userId = event.context.params?.id;

  const session = await useAuth().getCurrentSession();

  if (session.user !== userId) {
    throw createError({
      statusCode: 403,
      message: 'cannot modify other users',
    });
  }

  if (event.method === 'PATCH') {
    try {
      const body = await readBody(event);
      log.info('Updating user profile', { userId, body });

      const validatedBody = userProfileSchema.parse(body);

      const updateData: any = {};
      if (validatedBody.profile) {
        updateData.profile = validatedBody.profile;
      }
      if (validatedBody.nick !== undefined) {
        updateData.nick = validatedBody.nick;
      }

      const user = await prisma.users.update({
        where: { id: userId },
        data: updateData,
      });

      log.info('User profile updated successfully', { userId });

      return userView(user);
    } catch (error) {
      log.error('Failed to update user profile', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });

      if (error instanceof z.ZodError) {
        throw createError({
          statusCode: 400,
          message: 'invalid profile data',
          cause: error.issues,
        });
      }

      throw createError({
        statusCode: 500,
        message: 'failed to update user profile',
        cause: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  if (event.method === 'DELETE') {
    try {
      log.info('Deleting user account', { userId });

      await prisma.$transaction(async tx => {
        await tx.marks.deleteMany({
          where: { user: userId },
        });

        await tx.progress.deleteMany({
          where: { user: userId },
        });

        await tx.history.deleteMany({
          where: { user: userId },
        });

        await tx.groups.deleteMany({
          where: { user: userId },
        });

        await tx.settings
          .delete({
            where: { id: userId },
          })
          .catch(() => {});

        await tx.sessions.deleteMany({
          where: { user: userId },
        });

        await tx.users.delete({
          where: { id: userId },
        });
      });

      log.info('User account deleted successfully', { userId });

      return { success: true, message: 'user account deleted successfully' };
    } catch (error) {
      log.error('Failed to delete user account', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });

      throw createError({
        statusCode: 500,
        message: 'failed to delete user account',
        cause: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  throw createError({
    statusCode: 405,
    message: 'method not allowed',
  });
});
