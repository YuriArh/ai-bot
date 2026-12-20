import type { GroupId, TgChatId } from "./ids.ts";
import { decideJoin, editIsTracked, type GroupState } from "./lifecycle.ts";
import {
  type Decision,
  type GroupChat,
  type IncomingMessage,
  normalize,
  type Person,
  type SkipReason,
  updateIdOf,
} from "./normalize.ts";

export type StoredGroup = { id: GroupId; state: GroupState; joinedAt: Date };

/** Storage the ingestion use case needs; the database adapter implements it. */
export interface IngestStore {
  /** The group whose current Telegram chat id is this one, active or removed. */
  findGroup(chatId: TgChatId): Promise<StoredGroup | undefined>;
  createGroup(chat: GroupChat, addedBy: Person, at: Date): Promise<GroupId>;
  /** Back to active with its history; the notice is sent again. */
  restoreGroup(id: GroupId, chat: GroupChat, at: Date): Promise<void>;
  /** Deletes the expired group with its records and creates a new one, in one transaction. */
  replaceExpiredGroup(id: GroupId, chat: GroupChat, addedBy: Person, at: Date): Promise<GroupId>;
  markRemoved(id: GroupId, at: Date): Promise<void>;
  /** Idempotent: moves the group to the new chat id, merging a row already made for it. */
  migrateChat(fromChatId: TgChatId, toChatId: TgChatId): Promise<void>;
  group(id: GroupId): GroupStore;
}

/** Operations on one group's records; every one is scoped to that group. */
export interface GroupStore {
  rename(title: string): Promise<void>;
  upsertMember(person: Person, seenAt: Date): Promise<void>;
  /** Inserts once; a repeat of the same update changes nothing. */
  saveMessage(message: IncomingMessage): Promise<void>;
  /** Updates the text, or inserts the message if its original never arrived. */
  applyEdit(message: IncomingMessage): Promise<void>;
}

export type IngestResult =
  | { kind: "stored"; decision: Decision["kind"] }
  | { kind: "joined"; groupId: GroupId; chatId: TgChatId }
  | {
      kind: "skipped";
      reason: SkipReason | "no-active-group" | "edit-before-join";
      updateId: number | null;
      chatId: TgChatId | null;
    };

/**
 * Applies one Telegram update. Messages never change a group's status: a message from a chat
 * without an active group is skipped, so a message delivered after the bot was removed does not
 * bring the group back.
 */
export async function ingestUpdate(
  store: IngestStore,
  raw: unknown,
  now: Date,
): Promise<IngestResult> {
  const d = normalize(raw);
  const updateId = updateIdOf(raw);
  switch (d.kind) {
    case "skip":
      return { kind: "skipped", reason: d.reason, updateId: d.updateId, chatId: d.chatId };

    case "joined": {
      const existing = await store.findGroup(d.chat.chatId);
      const groupId = await join(store, existing, d.chat, d.addedBy, d.at, now);
      return { kind: "joined", groupId, chatId: d.chat.chatId };
    }

    case "left": {
      const existing = await store.findGroup(d.chatId);
      if (existing?.state.status === "active") await store.markRemoved(existing.id, d.at);
      return { kind: "stored", decision: d.kind };
    }

    case "migrate":
      await store.migrateChat(d.fromChatId, d.toChatId);
      return { kind: "stored", decision: d.kind };

    case "retitle": {
      const group = await activeGroup(store, d.chatId);
      if (!group) return noGroup(updateId, d.chatId);
      await store.group(group.id).rename(d.title);
      return { kind: "stored", decision: d.kind };
    }

    case "save":
    case "edit": {
      const m = d.message;
      const group = await activeGroup(store, m.chatId);
      if (!group) return noGroup(updateId, m.chatId);
      if (d.kind === "edit" && !editIsTracked(m.sentAt, group.joinedAt)) {
        return { kind: "skipped", reason: "edit-before-join", updateId, chatId: m.chatId };
      }
      const g = store.group(group.id);
      if (m.author.kind === "user") await g.upsertMember(m.author.user, m.editedAt ?? m.sentAt);
      if (d.kind === "save") await g.saveMessage(m);
      else await g.applyEdit(m);
      return { kind: "stored", decision: d.kind };
    }
  }
}

async function join(
  store: IngestStore,
  existing: StoredGroup | undefined,
  chat: GroupChat,
  addedBy: Person,
  at: Date,
  now: Date,
): Promise<GroupId> {
  if (!existing) return store.createGroup(chat, addedBy, at);
  switch (decideJoin(existing.state, now)) {
    case "replace-expired":
      return store.replaceExpiredGroup(existing.id, chat, addedBy, at);
    case "restore":
      await store.restoreGroup(existing.id, chat, at);
      return existing.id;
    case "keep-active":
      return existing.id;
  }
}

async function activeGroup(store: IngestStore, chatId: TgChatId) {
  const g = await store.findGroup(chatId);
  return g?.state.status === "active" ? g : undefined;
}

function noGroup(updateId: number | null, chatId: TgChatId): IngestResult {
  return { kind: "skipped", reason: "no-active-group", updateId, chatId };
}
