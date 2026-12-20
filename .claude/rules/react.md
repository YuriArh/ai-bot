---
paths:
  - "apps/miniapp/**"
---

# React mini-app (apps/miniapp)

Preliminary: the mini-app is phase 3. Library choices (Telegram SDK, data fetching) are made then and recorded here. React 19.x + Vite.

## Scope (D34: as simple as possible)

- Opened only from the menu button in the private chat with the bot. No links or buttons in groups.
- Two screens: pick a group (groups where the person wrote and `getChatMember` confirms membership), then a chat about that group. No other screens, lists or settings without the owner's decision.

## Talking to the server

- Only through the typed Hono client `hc<AppType>` imported as a type from `@ai-chat/server`. No hand-written fetch URLs or duplicated response types.
- Every request sends `Authorization: tma <initData>` with the raw `initData` string from Telegram. The client never sends a user id, and never trusts `initDataUnsafe` for anything but display.
- The group id in the URL is a choice, not a permission: the server re-checks membership on every request.
- Answers stream; show tokens as they arrive (first-token target < 5 s), and show the sources as quotes with author and date, with a message link only for supergroups.

## Look

- Follow Telegram theme params (colors, light/dark) through CSS variables, not a custom palette. Use Telegram's own back button and haptics where they fit.
- Keep dependencies few; ask before adding a UI kit, router or state library.
