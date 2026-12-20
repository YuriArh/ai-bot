# ADR-0010: Webhook и при разработке, через быстрый туннель Cloudflare

## Статус
Заменено ADR-0011 (D41) 2026-12-20: при разработке — long polling. Из этого решения остаётся `max_connections = 1` для webhook в production. Было: принято 2026-12-20 (D40). Заменяет long polling при разработке из D33; в production — webhook, как и было.

## Контекст
При long polling код приёма при разработке и в production разный: в production его вызывает маршрут webhook с проверкой секрета. Ошибки маршрута, секрета и ответа Telegram видны только в production.

## Решение
- `pnpm dev` запускает `cloudflared tunnel --url http://localhost:<PORT>` (без аккаунта), берёт адрес `*.trycloudflare.com` из его вывода, создаёт секрет в памяти (32 байта, hex), запускает сервер в режиме перезапуска и вызывает `setWebhook` с `secret_token`, `allowed_updates = [message, edited_message, my_chat_member]` и `max_connections = 1`. Регистрация повторяется, пока новый адрес не начнёт открываться у Telegram.
- Туннелем, секретом и webhook владеет родительский процесс: перезапуск сервера при правке кода их не меняет.
- `max_connections = 1` и в production: обновления по одному, порядок Telegram сохраняется, обработчики не гонятся друг с другом. Код всё равно выдерживает повтор и обратный порядок.
- В фазе 3 (потоковые ответы мини-приложения) нужен туннель с SSE — отдельное решение: именованный туннель Cloudflare или ngrok.

## Рассмотренные варианты
- **Long polling при разработке** — проще, но маршрут webhook проверяется только в production.
- **ngrok** — нужен аккаунт; бесплатный адрес тоже меняется.

## Последствия
- Плюсы: при разработке работает тот же путь, что в production.
- Минусы: адрес меняется при каждом запуске; после остановки `pnpm dev` webhook указывает на закрытый туннель, Telegram копит обновления до 24 ч и отдаёт их при следующем запуске; быстрый туннель — до 200 одновременных запросов, без SSE, только для разработки.

## Источники
- https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/ (прочитано 2026-12-20)
- https://core.telegram.org/bots/api#setwebhook (прочитано 2026-12-20)
