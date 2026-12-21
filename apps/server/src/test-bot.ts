// A fake getMe answer for tests that build a grammY Bot without the network.
import type { BotInfo } from "./bot/bot.ts";

export const botInfo: BotInfo = {
  id: 99,
  is_bot: true,
  first_name: "Dev bot",
  username: "dev_bot",
  can_join_groups: true,
  can_read_all_group_messages: true,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
  supports_guest_queries: false,
  needs_inline_query_location: false,
  has_topic_sidebar: false,
  can_manage_bots: false,
  supports_join_request_queries: false,
};
