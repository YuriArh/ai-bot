// vitest globalSetup: this package's own test database, so it never races core's tests.
import { setupTestDatabase } from "@ai-chat/core/testing";

export const TEST_DATABASE = "ai_chat_server_test";

export default function setup(): Promise<void> {
  return setupTestDatabase(TEST_DATABASE);
}
