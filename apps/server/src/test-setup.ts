import { setupTestDatabase } from "@ai-chat/db/testing";

export const TEST_DATABASE = "ai_chat_server_test";

export default function setup(): Promise<void> {
  return setupTestDatabase(TEST_DATABASE);
}
