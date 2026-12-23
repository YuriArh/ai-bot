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
  /** Inserts once; a repeat of the same update changes nothing. Returns whether it was new. */
  saveMessage(message: IncomingMessage): Promise<boolean>;
  /**
   * Updates a stored message's text and counts the edit in its version, which labeling compares
   * with the version a window read. If it is not stored, inserts it only when `insertIfMissing`
   * (its original never arrived). Returns whether a row was written.
   */
  applyEdit(message: IncomingMessage, opts: { insertIfMissing: boolean }): Promise<boolean>;
}

export type IngestResult =
  // `fresh`: stored now for the first time, not a repeat of an update already handled.
  | { kind: "stored"; decision: "save"; fresh: boolean }
  | { kind: "stored"; decision: Exclude<Decision["kind"], "save"> }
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
      const g = store.group(group.id);
      if (d.kind === "edit") {
        // A stored message is always updated, also one kept through a removal and restore; an
        // unknown one is added only if it was sent after the bot joined.
        const insertIfMissing = editIsTracked(m.sentAt, group.joinedAt);
        if (!(await g.applyEdit(m, { insertIfMissing }))) {
          return { kind: "skipped", reason: "edit-before-join", updateId, chatId: m.chatId };
        }
        if (m.author.kind === "user") await g.upsertMember(m.author.user, m.editedAt ?? m.sentAt);
        return { kind: "stored", decision: d.kind };
      }
      const fresh = await g.saveMessage(m);
      if (m.author.kind === "user") await g.upsertMember(m.author.user, m.sentAt);
      return { kind: "stored", decision: d.kind, fresh };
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
