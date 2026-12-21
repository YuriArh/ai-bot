# Инженерные стандарты

Принято владельцем 2026-12-20. По этим стандартам пишется и ревьюится код (субагент `reviewer`). Правила по частям кода — в `AGENTS.md` папок `apps/server`, `apps/miniapp`, `packages/domain`, `packages/db`.

## Безопасность

| Стандарт | Что значит у нас |
|---|---|
| [OWASP Top 10 for LLM Applications 2025](https://genai.owasp.org/llm-top-10/) | **LLM01 prompt injection:** текст из чата — данные, а не команды; он не меняет инструменты, группу и лимиты (тест 16). **LLM02 утечка:** ни одна выдача не смешивает группы; доступ только через `forGroup`. **LLM06 лишние полномочия:** у агента пять инструментов только для чтения, границы — в коде. **LLM10 неограниченный расход:** лимиты на группу и человека, таймауты и `max_tokens` у каждого вызова модели (тест 17) |
| [OWASP ASVS 5.0](https://owasp.org/ASVS/), уровень 1 + разделы о входе и доступе уровня 2 | Список проверок для API мини-приложения и webhook |
| [Telegram: проверка данных Mini App](https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app) | HMAC-SHA256: ключ `HMAC("WebAppData", токен)`, по сырой строке `initData` (пары по алфавиту, через `\n`, без `hash`); сравнение за постоянное время; проверка свежести `auth_date`. `initDataUnsafe` — только для показа |
| [Telegram: `setWebhook` `secret_token`](https://core.telegram.org/bots/api#setwebhook) | Заголовок `X-Telegram-Bot-Api-Secret-Token` сверяется за постоянное время |

## API

- Ошибки API мини-приложения — [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html), `application/problem+json`: `type`, `title`, `status`, `detail`. Без стека и внутренних подробностей.

## Зависимости и секреты

- pnpm ставит версии не моложе суток: `minimumReleaseAge: 1440` в `pnpm-workspace.yaml` ([pnpm settings](https://pnpm.io/settings)). Установочные скрипты — только из списка `allowBuilds`.
- Секреты ищет [gitleaks](https://github.com/gitleaks/gitleaks) перед каждым коммитом (по подготовленным файлам, значения скрыты).
- В фазе 4, когда появится CI: те же проверки в CI, сканирование уязвимостей зависимостей и автообновления с той же задержкой.

## База данных

- Миграции проверяет [squawk](https://github.com/sbdchd/squawk) (`.squawk.toml`: Postgres 17, миграции внутри транзакции). Тайм-ауты `lock_timeout` и `statement_timeout` задаёт подключение мигратора (`packages/db/src/migrate.ts`, ADR-0009), поэтому в файлах их нет. Миграции только вперёд.
- Изменения схемы в production — «сначала расширить, потом сузить»: добавить новое, перевести код, потом убрать старое; без простоя.

## Логи

- Структурированный JSON через pino. В логи не попадают текст сообщений, имена, токены и initData — только id и коды.
- OpenTelemetry — позже: его модуль для pino пока поддерживает версии ниже 10 ([npm](https://npmjs.com/package/@opentelemetry/instrumentation-pino)).

## Код

- TypeScript 7 в строгом режиме (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), Biome с рекомендованными правилами.

## Как это проверяется

| Где | Что |
|---|---|
| Claude Code, перед Bash | хук `.claude/hooks/guard-bash.sh`: не читать `.env*` и `data/`, не обходить проверки коммита (`--no-verify`, `LEFTHOOK=0`) |
| Claude Code, права | `permissions.deny`: `Read(./.env)`, `Read(./.env.*)`, `Read(./data/**)` |
| Claude Code, после правки | хук `.claude/hooks/format.sh`: Biome форматирует изменённый файл |
| Git, перед коммитом | lefthook (`lefthook.yml`): gitleaks, squawk по изменённым миграциям, `pnpm check` |
| Ревью | субагент `reviewer` по этому документу; факты о внешних API — субагент `docs-checker` |

Хуки Claude Code — защита от ошибок агента, а не граница безопасности: по документации Claude Code запрет на чтение не перекрывает всех способов прочитать файл из Bash ([permissions](https://code.claude.com/docs/en/permissions)).
