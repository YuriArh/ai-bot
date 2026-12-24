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

export interface IngestStore {
  /** Active or removed. */
  findGroup(chatId: TgChatId): Promise<StoredGroup | undefined>;
  createGroup(chat: GroupChat, addedBy: Person, at: Date): Promise<GroupId>;
  restoreGroup(id: GroupId, chat: GroupChat, at: Date): Promise<void>;
  /** One transaction: the expired group and its records go, a new group comes. */
  replaceExpiredGroup(id: GroupId, chat: GroupChat, addedBy: Person, at: Date): Promise<GroupId>;
  markRemoved(id: GroupId, at: Date): Promise<void>;
  /** Idempotent; merges a row already made for the new chat id. */
  migrateChat(fromChatId: TgChatId, toChatId: TgChatId): Promise<void>;
  group(id: GroupId): GroupStore;
}

export interface GroupStore {
  rename(title: string): Promise<void>;
  upsertMember(person: Person, seenAt: Date): Promise<void>;
  /** Idempotent; returns whether the row is new. */
  saveMessage(message: IncomingMessage): Promise<boolean>;
  /** Bumps the message's version, which labeling compares with the one a window read. */
  applyEdit(message: IncomingMessage, opts: { insertIfMissing: boolean }): Promise<boolean>;
}

export type IngestResult =
  | { kind: "stored"; decision: "save"; fresh: boolean }
  | { kind: "stored"; decision: Exclude<Decision["kind"], "save"> }
  | { kind: "joined"; groupId: GroupId; chatId: TgChatId }
  | {
      kind: "skipped";
      reason: SkipReason | "no-active-group" | "edit-before-join";
      updateId: number | null;
      chatId: TgChatId | null;
    };

// Messages never change a group's status: one delivered after the bot was removed is skipped and
// does not bring the group back.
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
    case "left":
      await leave(store, d.chatId, d.at);
      return { kind: "stored", decision: d.kind };
    case "migrate":
      await store.migrateChat(d.fromChatId, d.toChatId);
      return { kind: "stored", decision: d.kind };
    case "retitle":
      return retitle(store, d.chatId, d.title, updateId);
    case "save":
      return save(store, d.message, updateId);
    case "edit":
      return edit(store, d.message, updateId);
  }
}

async function leave(store: IngestStore, chatId: TgChatId, at: Date): Promise<void> {
  const existing = await store.findGroup(chatId);
  if (existing?.state.status === "active") await store.markRemoved(existing.id, at);
}

async function retitle(
  store: IngestStore,
  chatId: TgChatId,
  title: string,
  updateId: number | null,
): Promise<IngestResult> {
  const group = await activeGroup(store, chatId);
  if (!group) return noGroup(updateId, chatId);
  await store.group(group.id).rename(title);
  return { kind: "stored", decision: "retitle" };
}

async function save(
  store: IngestStore,
  m: IncomingMessage,
  updateId: number | null,
): Promise<IngestResult> {
  const found = await groupOf(store, m.chatId);
  if (!found) return noGroup(updateId, m.chatId);
  const { g } = found;
  const fresh = await g.saveMessage(m);
  if (m.author.kind === "user") await g.upsertMember(m.author.user, m.sentAt);
  return { kind: "stored", decision: "save", fresh };
}

async function edit(
  store: IngestStore,
  m: IncomingMessage,
  updateId: number | null,
): Promise<IngestResult> {
  const found = await groupOf(store, m.chatId);
  if (!found) return noGroup(updateId, m.chatId);
  const { g, group } = found;
  const insertIfMissing = editIsTracked(m.sentAt, group.joinedAt);
  if (!(await g.applyEdit(m, { insertIfMissing }))) {
    return { kind: "skipped", reason: "edit-before-join", updateId, chatId: m.chatId };
  }
  if (m.author.kind === "user") await g.upsertMember(m.author.user, m.editedAt ?? m.sentAt);
  return { kind: "stored", decision: "edit" };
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

async function groupOf(store: IngestStore, chatId: TgChatId) {
  const group = await activeGroup(store, chatId);
  return group && { group, g: store.group(group.id) };
}

function noGroup(updateId: number | null, chatId: TgChatId): IngestResult {
  return { kind: "skipped", reason: "no-active-group", updateId, chatId };
}
