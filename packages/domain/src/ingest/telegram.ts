import { z } from "zod";
import { TgChatId, TgMessageId, TgUserId } from "./ids.ts";

// The part of a Telegram update this bot reads (https://core.telegram.org/bots/api#update).
// Unknown fields are dropped; a missing required field makes the update unparsable.

const User = z.object({
  id: TgUserId,
  is_bot: z.boolean(),
  first_name: z.string(),
  last_name: z.string().optional(),
  username: z.string().optional(),
});

const Chat = z.object({
  id: TgChatId,
  type: z.enum(["private", "group", "supergroup", "channel"]),
  title: z.string().optional(),
  is_forum: z.boolean().optional(),
});

const Message = z.object({
  message_id: TgMessageId,
  date: z.number().int(),
  chat: Chat,
  from: User.optional(),
  sender_chat: Chat.optional(),
  text: z.string().optional(),
  caption: z.string().optional(),
  edit_date: z.number().int().optional(),
  reply_to_message: z.object({ message_id: TgMessageId }).optional(),
  message_thread_id: z.number().int().optional(),
  is_topic_message: z.boolean().optional(),
  is_automatic_forward: z.boolean().optional(),
  migrate_to_chat_id: TgChatId.optional(),
  migrate_from_chat_id: TgChatId.optional(),
  new_chat_title: z.string().optional(),
});

const ChatMember = z.object({
  status: z.enum(["creator", "administrator", "member", "restricted", "left", "kicked"]),
  user: User,
  is_member: z.boolean().optional(),
});

const ChatMemberUpdated = z.object({
  chat: Chat,
  from: User,
  date: z.number().int(),
  old_chat_member: ChatMember,
  new_chat_member: ChatMember,
});

export const Update = z.object({
  update_id: z.number().int(),
  message: Message.optional(),
  edited_message: Message.optional(),
  my_chat_member: ChatMemberUpdated.optional(),
});

export type Update = z.infer<typeof Update>;
export type TgMessage = z.infer<typeof Message>;
export type TgChat = z.infer<typeof Chat>;
export type TgUser = z.infer<typeof User>;
export type TgChatMember = z.infer<typeof ChatMember>;
export type TgMemberUpdate = z.infer<typeof ChatMemberUpdated>;
