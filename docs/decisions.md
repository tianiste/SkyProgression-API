# Decisions

Why things are the way they are. Architecture decisions are presented to the owner first and recorded here once
chosen. Newest first. Entries below were made before this file existed, so they record the choice only.

## 2026-10-27: A thin Cloudflare Worker in front of Hypixel

- **Context:** players should need only the mod; hosting should cost nothing and need no upkeep.
- **Chosen by the owner:** a Worker on the free plan that passes data through; no TypeScript copy of the engine.
- **Consequences:** calculations stay in the mod's `core/`.
