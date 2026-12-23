// Les refresh tokens ne sont jamais stockés en clair : on garde leur SHA-256.
export function createRefreshTokensRepo(db) {
  const col = db.collection('refresh_tokens');
  return {
    insert: ({ tokenHash, userId, sid, expiresAt }) =>
      col.insertOne({ tokenHash, userId: String(userId), sid, expiresAt, createdAt: new Date() }),
    findByHash: (tokenHash) => col.findOne({ tokenHash, expiresAt: { $gt: new Date() } }),
    deleteBySid: (sid) => col.deleteMany({ sid }),
    /** Consomme atomiquement le token (rotation : usage unique). */
    async consume(tokenHash) {
      return col.findOneAndDelete({ tokenHash, expiresAt: { $gt: new Date() } });
    },
    deleteByHash: (tokenHash) => col.deleteOne({ tokenHash }),
    deleteAllForUser: (userId) => col.deleteMany({ userId: String(userId) }),
  };
}
