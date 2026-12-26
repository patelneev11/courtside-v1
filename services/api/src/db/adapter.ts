import type { Adapter } from "@auth/core/adapters";
import { adapterUser, type AuthStore } from "./types.js";

export function createCourtsideAuthAdapter(store: AuthStore) {
  return {
    createUser: (user) => store.createUser(user),
    getUser: (id) => store.getUser(id),
    updateUser: (user) => store.updateUser(user),
    async getUserByEmail(email) {
      const user = await store.getUserByEmail(email);
      return user ? adapterUser(user) : null;
    },
    getUserByAccount: ({ provider, providerAccountId }) => store.getUserByAccount(provider, providerAccountId),
    linkAccount: (account) => store.linkAccount(account),
    unlinkAccount: ({ provider, providerAccountId }) => store.unlinkAccount(provider, providerAccountId),
    createSession: (session) => store.createSession(session),
    getSessionAndUser: (token) => store.getSessionAndUser(token),
    updateSession: (session) => store.updateSession(session),
    deleteSession: (token) => store.deleteSession(token),
    createVerificationToken: (token) => store.createVerificationToken(token),
    useVerificationToken: (input) => store.useVerificationToken(input),
  } satisfies Adapter;
}
