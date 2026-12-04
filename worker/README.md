# 2020mods Anonymous Forum API (Cloudflare Workers + D1)

Минимальный бесплатный бэкенд для анонимного форума и предложений на `2020mods.github.io`.
Не хранит IP-адреса, email, пароли и куки.

## Пошаговый деплой (бесплатно)

1. Установи Node.js (если ещё не установлен) и войди в Cloudflare:
   ```bash
   cd worker
   npx wrangler login
   ```

2. Создай бесплатную базу данных D1:
   ```bash
   npx wrangler d1 create 2020mods-forum
   ```
   Скопируй выданный `database_id` и вставь его в `worker/wrangler.toml` вместо `REPLACE_WITH_YOUR_D1_DATABASE_ID`.

3. Примени схему таблиц:
   ```bash
   npx wrangler d1 execute 2020mods-forum --remote --file=./schema.sql
   ```

4. Задай секретный ключ администратора (чтобы удалять спам, закреплять/закрывать темы и писать в раздел `Information`):
   ```bash
   npx wrangler secret put ADMIN_TOKEN
   ```
   *(Опционально для защиты от ботов можно создать бесплатный виджет Cloudflare Turnstile и добавить `npx wrangler secret put TURNSTILE_SECRET`.)*

5. Задеплой Worker:
   ```bash
   npx wrangler deploy
   ```
   После деплоя Cloudflare выдаст адрес вида `https://2020mods-forum-api.<твой-субдомен>.workers.dev`.
   Вставь этот адрес в `forum/config.js` на сайте, и форум сразу заработает.
