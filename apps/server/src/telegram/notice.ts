/**
 * Sent once when the bot is added to a group. Questions are asked in the group only (D53): the
 * private chat does not answer yet. Draft; the final text comes in phase 4.
 */
export function noticeText(botUsername: string): string {
  return `Привет! Я сохраняю сообщения этой группы, чтобы отвечать на вопросы о переписке: что решили, кто что говорил, когда это было. Чтобы спросить, отметьте меня (@${botUsername}) или ответьте на моё сообщение. Если удалить меня из группы, её данные удалятся через 7 дней.`;
}
