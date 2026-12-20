// Fake Telegram updates for tests, shaped like the Bot API sends them.

let nextUpdateId = 1;

export const GROUP_ANONYMOUS_BOT = 1087968824;
export const TELEGRAM_SERVICE = 777000;

export type ChatRef = { id: number; type?: "private" | "group" | "supergroup" | "channel" };
export type UserRef = { id: number; first_name?: string; is_bot?: boolean; username?: string };

const chat = (c: ChatRef) => ({
  id: c.id,
  type: c.type ?? "group",
  ...(c.type === "private" ? { first_name: "Аня" } : { title: `Группа ${c.id}` }),
});
const user = (u: UserRef) => ({
  id: u.id,
  is_bot: u.is_bot ?? false,
  first_name: u.first_name ?? `Человек ${u.id}`,
  ...(u.username ? { username: u.username } : {}),
});
const unix = (d: Date) => Math.floor(d.getTime() / 1000);

export function textMessage(opts: {
  chat: ChatRef;
  from: UserRef;
  msgId: number;
  text?: string;
  caption?: string;
  at: Date;
  extra?: Record<string, unknown>;
}) {
  return {
    update_id: nextUpdateId++,
    message: message(opts),
  };
}

export function editedMessage(opts: {
  chat: ChatRef;
  from: UserRef;
  msgId: number;
  text: string;
  at: Date;
  editedAt: Date;
}) {
  return {
    update_id: nextUpdateId++,
    edited_message: { ...message(opts), edit_date: unix(opts.editedAt) },
  };
}

function message(opts: {
  chat: ChatRef;
  from: UserRef;
  msgId: number;
  text?: string;
  caption?: string;
  at: Date;
  extra?: Record<string, unknown>;
}) {
  return {
    message_id: opts.msgId,
    date: unix(opts.at),
    chat: chat(opts.chat),
    from: user(opts.from),
    ...(opts.text === undefined ? {} : { text: opts.text }),
    ...(opts.caption === undefined ? {} : { caption: opts.caption }),
    ...opts.extra,
  };
}

type Status = "creator" | "administrator" | "member" | "restricted" | "left" | "kicked";

export function botMembership(opts: {
  chat: ChatRef;
  by: UserRef;
  bot: UserRef;
  from: Status;
  to: Status;
  at: Date;
}) {
  return {
    update_id: nextUpdateId++,
    my_chat_member: {
      chat: chat(opts.chat),
      from: user(opts.by),
      date: unix(opts.at),
      old_chat_member: { status: opts.from, user: user({ ...opts.bot, is_bot: true }) },
      new_chat_member: { status: opts.to, user: user({ ...opts.bot, is_bot: true }) },
    },
  };
}

/** The two service messages Telegram sends when a group becomes a supergroup. */
export function migration(opts: { fromChatId: number; toChatId: number; by: UserRef; at: Date }) {
  const base = { date: unix(opts.at), from: user(opts.by) };
  return {
    inOldGroup: {
      update_id: nextUpdateId++,
      message: {
        ...base,
        message_id: 900,
        chat: chat({ id: opts.fromChatId, type: "group" }),
        migrate_to_chat_id: opts.toChatId,
      },
    },
    inSupergroup: {
      update_id: nextUpdateId++,
      message: {
        ...base,
        message_id: 1,
        chat: chat({ id: opts.toChatId, type: "supergroup" }),
        migrate_from_chat_id: opts.fromChatId,
      },
    },
  };
}
