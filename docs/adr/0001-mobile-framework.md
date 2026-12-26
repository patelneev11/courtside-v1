# 0001 — Mobile framework

**Status:** Proposed

## Problem

The player app needs iOS and Android clients alongside the Next.js website. Session recording and health integrations need native access without maintaining two full phone apps.

## Options

- **React Native with Expo:** one TypeScript phone app, with native extensions where needed.
- **Flutter:** one phone app with native bridges, but no direct reuse of the TypeScript contracts and business rules.
- **Swift and Kotlin:** direct platform access at the cost of two phone implementations. A web wrapper would still need native health and watch integrations.

## Decision

Use React Native with Expo development builds for iOS and Android. Keep Next.js for the player and coach web apps. Share the generated TypeScript API client and `packages/ui` tokens; the API enforces entitlements. Use native integrations in `apps/mobile` for Apple Health, Health Connect and watch session recording as scoped. Session recording is not line calling.

**Consequences:** Test native integrations on real devices with development builds, not Expo Go. V1 keeps uploaded clip analysis and its HUD; live line calling, its native camera module and watchOS line-call UI are deferred to v2.
