/**
 * Sent once when the bot is added to a group. Questions are asked in the group only (D53): the
 * private chat does not answer yet. Draft; the final text comes in phase 4.
 */
export function noticeText(botUsername: string): string {
  return `Привет, я Эхо! С этого момента сохраняю сообщения группы, чтобы потом подсказать, что решили, кто что говорил и когда. Покажу и цитату, чтобы не верить мне на слово.\n\nЧтобы спросить, отметьте меня (@${botUsername}) или ответьте на моё сообщение. Что было до меня, я не вижу, а голосовые, картинки и файлы пока не понимаю, только текст и подписи.\n\nЕсли удалить меня из группы, её данные удалятся через 7 дней.`;
}
