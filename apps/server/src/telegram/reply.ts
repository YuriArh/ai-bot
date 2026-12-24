import type { Api } from "grammy";

export type Reply = (chatId: number, replyToMsgId: number, text: string) => Promise<void>;

export function replyIn(api: Api): Reply {
  return async (chatId, replyToMsgId, text) => {
    await api.sendMessage(chatId, text, {
      reply_parameters: { message_id: replyToMsgId, allow_sending_without_reply: true },
      link_preview_options: { is_disabled: true },
    });
  };
}
