import argon2 from 'argon2';

export const hashPassword = (pw) => argon2.hash(pw, { type: argon2.argon2id });

export async function verifyPassword(hash, pw) {
  try {
    return await argon2.verify(hash, pw);
  } catch {
    return false;
  }
}

// Hash factice pour égaliser le temps de réponse quand l'email n'existe pas.
let dummy;
export async function dummyVerify(pw) {
  dummy ??= await hashPassword('dummy-password-for-timing');
  await verifyPassword(dummy, pw);
}
