import { uuidv7 } from 'uuidv7';
import { prisma } from './prisma';
import nacl from 'tweetnacl';

const CHALLENGE_EXPIRY_MS = 10 * 60 * 1000;

export function useChallenge() {
  const createChallengeCode = async (flow: string, authType: string) => {
    const now = new Date();
    const expiryDate = new Date(now.getTime() + CHALLENGE_EXPIRY_MS);

    return await prisma.codes.create({
      data: {
        code: uuidv7(),
        flow,
        type: authType,
        created: now,
        expires: expiryDate,
      },
    });
  };

  const verifyChallengeCode = async (
    code: string,
    publicKey: string,
    signature: string,
    flow: string,
    authType: string
  ) => {
    const challengeCode = await prisma.codes.findUnique({
      where: { code },
    });

    if (!challengeCode) {
      throw new Error('Invalid challenge code');
    }

    if (challengeCode.flow !== flow || challengeCode.type !== authType) {
      throw new Error('Invalid challenge flow or auth type');
    }

    if (new Date(challengeCode.expires) < new Date()) {
      throw new Error('Challenge code expired');
    }

    const isValidSignature = verifySignature(code, publicKey, signature);
    if (!isValidSignature) {
      throw new Error('Invalid signature');
    }

    await prisma.codes.delete({
      where: { code },
    });

    return true;
  };

  const verifySignature = (data: string, publicKey: string, signature: string) => {
    try {
      let normalizedSignature = signature.replace(/-/g, '+').replace(/_/g, '/');
      while (normalizedSignature.length % 4 !== 0) {
        normalizedSignature += '=';
      }

      let normalizedPublicKey = publicKey.replace(/-/g, '+').replace(/_/g, '/');
      while (normalizedPublicKey.length % 4 !== 0) {
        normalizedPublicKey += '=';
      }

      const signatureBuffer = Buffer.from(normalizedSignature, 'base64');
      const publicKeyBuffer = Buffer.from(normalizedPublicKey, 'base64');
      const messageBuffer = Buffer.from(data);

      return nacl.sign.detached.verify(messageBuffer, signatureBuffer, publicKeyBuffer);
    } catch (error) {
      console.error('Signature verification error:', error);
      return false;
    }
  };

  return {
    createChallengeCode,
    verifyChallengeCode,
  };
}
