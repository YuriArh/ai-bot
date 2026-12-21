import { z } from "zod";

// Identifiers that are easy to mix up get their own types. Telegram ids fit in 52 bits,
// so a JS number holds them exactly.

export const TgChatId = z.number().int().safe().brand<"TgChatId">();
export type TgChatId = z.infer<typeof TgChatId>;

export const TgUserId = z.number().int().safe().brand<"TgUserId">();
export type TgUserId = z.infer<typeof TgUserId>;

/** A message id is unique only inside one Telegram chat. */
export const TgMessageId = z.number().int().safe().brand<"TgMessageId">();
export type TgMessageId = z.infer<typeof TgMessageId>;

/** Our own id of a group; it survives the supergroup migration, the Telegram chat id does not. */
export const GroupId = z.number().int().positive().safe().brand<"GroupId">();
export type GroupId = z.infer<typeof GroupId>;

/** Our own id of a stored message (`messages.id`): unique across chats, unlike a Telegram id. */
export const MessageId = z.number().int().positive().safe().brand<"MessageId">();
export type MessageId = z.infer<typeof MessageId>;
