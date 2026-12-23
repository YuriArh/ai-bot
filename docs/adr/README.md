# Решения об архитектуре (ADR)

Формат — шаблон навыка `architecture-designer`. Номер решения владельца (D…) — в `docs/plan/bot-system-plan.md`, раздел 1. Обзор и находки ревью — `docs/architecture/README.md`.

| ADR | Решение | Статус | Из плана |
|---|---|---|---|
| [0001](0001-modular-monolith-single-process.md) | Модульный монолит в одном постоянном процессе | Принято | D16, D21, D22 |
| [0002](0002-hono-grammy-backend.md) | Hono + grammY на Node | Принято | D22 |
| [0003](0003-telegram-initdata-auth.md) | Вход только через initData, без сессий | Принято | D22 |
| [0004](0004-postgres-single-store.md) | Postgres — единственное хранилище | Принято | D9, D24 |
| [0005](0005-hybrid-search-rrf.md) | Гибридный поиск с RRF, без reranker | Принято; «топ-10» и «векторы по кускам» заменены ADR-0016 | D24 |
| [0006](0006-label-when-quiet.md) | Разметка, когда разговор затих | Принято; строка на кусок и блокировка группы заменены ADR-0014 | D28 |
| [0007](0007-read-only-agent-tools.md) | Агент: пять инструментов только для чтения | Принято; шестой инструмент — ADR-0015; «без ссылок — не найдено» только для ответа про чат — ADR-0017 | D29 |
| [0008](0008-plain-postgres-no-supabase.md) | Обычный Postgres вместо Supabase | Принято; пункт о dbmate заменён ADR-0009 | D37 |
| [0009](0009-drizzle-migrations.md) | Drizzle ORM и миграции drizzle-kit вместо dbmate | Принято | D38, D39 |
| [0010](0010-dev-webhook-tunnel.md) | Webhook и при разработке, через быстрый туннель Cloudflare | Заменено ADR-0011 | D40 |
| [0011](0011-dev-long-polling.md) | Long polling при разработке | Принято | D41 |
| [0012](0012-turborepo.md) | Turborepo поверх pnpm workspaces | Принято | D42 |
| [0013](0013-packages-split.md) | Пакеты domain, db, env и typescript-config вместо packages/core | Принято | D43 |
| [0014](0014-topics-with-memory.md) | Разметка темами с памятью, захват окна вместо группы | Принято | D47–D49 |
| [0015](0015-sql-tool-isolation.md) | Инструмент `sql`, изоляция ролью и view | Принято | D52 |
| [0016](0016-search-topics-citations.md) | Поиск по темам и карточкам, топ-20, источники из ответов инструментов | Принято | D50, D51 |
| [0017](0017-answer-kinds.md) | Три вида ответа: про чат с источниками, разговор, общие знания | Принято | D58 |

Новое решение — новый файл со следующим номером. Отменённое не удаляется: статус «Заменено ADR-…».
