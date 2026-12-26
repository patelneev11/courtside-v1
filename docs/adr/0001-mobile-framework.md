# 0001 — Mobile framework

**Status:** Proposed

## Problem

The player app needs iOS and Android clients alongside the Next.js website. Phone-camera line calling and Apple Watch communication need native APIs without maintaining two full player apps.

## Options

- **React Native with Expo:** one TypeScript phone app, with native extensions where needed.
- **Flutter:** one phone app with native bridges, but no direct reuse of the TypeScript contracts and business rules.
- **Swift and Kotlin:** direct platform access at the cost of two phone implementations. A web wrapper would share more UI but leave the camera and Watch work native anyway.

## Decision

Use React Native with Expo development builds for the player app. Keep Next.js for the website and Coach Portal. Share validated API contracts, entitlement rules and design tokens, not UI runtime code. Use a native phone module for camera processing and a Swift watchOS target for the companion; keep the time-critical call on the phone, not behind the network or AI Coach queue.

**Consequences:** Expo Go is not the native integration test environment. Before committing to a line-calling ship date, test camera throughput and Watch delivery on real hardware and on court against the reference target of roughly 0.5 s per call. A missed target goes to the founder as a scope decision, not a silent removal.
