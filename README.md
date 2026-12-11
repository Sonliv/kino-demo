# Полка

Сервис оценок фильмов, сериалов, аниме и игр: поиск, оценки от 1 до 10, списки и папки, обзоры, лента друзей,
рекомендации, тир-листы, достижения, поддержка и админка. Проект полного цикла, работает в продакшене.

**[Открыть сайт](https://nashapolka.ru)** · **[Презентация проекта](https://nashapolka.ru/landing)** · **[К коду](#карта-кода)**

| Поиск, который прощает опечатки | Рекомендации ещё до регистрации |
|---|---|
| ![Поиск фильма с опечаткой](preview/search.gif) | ![Гость отмечает фильмы и получает подборку](preview/quickstart.gif) |
| **Оценка в одно движение** | **Тир-листы с перетаскиванием** |
| ![Статус и оценка фильма](preview/rate.gif) | ![Постеры перетаскивают по уровням](preview/tierlist.gif) |

## Коротко о проекте

- **~47 000 строк** TypeScript и Vue, из них больше трети — тесты.
- **600+ тестов бэкенда** на настоящей MongoDB, плюс Vitest и Playwright.
- **8 внешних источников данных** (TMDB, RAWG, Steam, DeepL, Кинопоиск, Shikimori, Wikidata, YouTube); сбой
  второстепенного не ломает страницу.
- **4 способа входа** через сторонние сервисы: Google, Discord, Steam, Telegram.
- **ИИ на Groq** проверяет аватарки и отбирает рекомендации, причём страницу его ответ не задерживает.
- **Адаптив от 320 px до 4K.**

Здесь не весь проект, а выборка примерно в 6 000 строк (≈ 13 %). Файлы скопированы без изменений и лежат по тем
же путям, что и в проекте. Часть импортов ведёт к модулям, которых здесь нет: код предназначен для чтения,
а не для запуска.

## Стек

| Часть | Технологии |
|---|---|
| Фронтенд | Nuxt 4 (SSR), Vue 3, TypeScript, Tailwind CSS 4, vue-draggable-plus |
| Бэкенд | Bun, Hono, `@hono/zod-openapi`, MongoDB + Mongoose, sharp |
| Тесты | `bun test`, Vitest, Playwright |
| Инфраструктура | Docker Compose, Caddy, прокси-туннель для недоступных из РФ API |

## Архитектура

```
Браузер ──► Caddy ──► Nuxt 4 (SSR) ⇄ API (Bun + Hono) ⇄ MongoDB
                                          │
                                          ├─► каталоги и рейтинги (TMDB, RAWG, Steam…)
                                          ├─► вход через сервисы (OAuth / OpenID)
                                          └─► фоновые очереди ──► Groq
```

```
code/
├── backend/
│   ├── src/
│   │   ├── app.ts          точка сборки: доступ, лимиты, ошибки, роуты
│   │   ├── lib/            общее: роутер, ошибки, кэш, лимиты, сессии, картинки
│   │   └── cmd/<домен>/    controllers → service → models
│   └── test/               интеграционные тесты API
└── frontend/
    ├── app/
    │   ├── pages/          страницы
    │   ├── components/     ui/ (примитивы) и features/ (по фичам)
    │   ├── composables/    переиспользуемая логика
    │   ├── plugins/        клиент API, перенос действий гостя
    │   └── utils/          чистые функции
    ├── test/               юнит-тесты
    └── e2e/                сценарии в браузере
```

## Четыре фрагмента, с которых стоит начать

### Два сохранения одновременно не затирают друг друга

Номер версии входит в условие запроса, поэтому из двух сохранений одной копии проходит ровно одно.
[tierlists.service.ts](code/backend/src/cmd/tierlists/tierlists.service.ts)

```ts
// The version is part of the filter: of two simultaneous saves from the same copy, one wins.
const updated = await TierListModel.findOneAndUpdate(
  { _id: list._id, user: userId, version: input.version },
  {
    $set: { title: input.title, description: input.description, visibility: input.visibility, tiers: input.tiers, placements },
    $inc: { version: 1 },
  },
  { returnDocument: "after" },
);
if (!updated) throw new HttpError(409, "Тир-лист изменён в другом окне. Обновите страницу.");
```

### Пользователь не ждёт внешний API

Просроченный ответ отдаётся сразу, а свежий загружается в фоне. [cache.ts](code/backend/src/lib/cache.ts)

```ts
const hit = await CacheModel.findOne({ key, expiresAt: { $gt: new Date() } }).lean();
if (!hit) return loadAndStore(key, ttlSeconds, staleSeconds, load);

if (hit.freshUntil && hit.freshUntil.getTime() <= Date.now()) {
  void loadAndStore(key, ttlSeconds, staleSeconds, load).catch((error: unknown) =>
    console.error("Background cache refresh failed, serving the old value", error),
  );
}
return hit.value as T;
```

### Приватность решается в одном месте

Чужое скрытое отвечает 404, а не 403, чтобы не подтверждать, что оно существует.
[privacy.ts](code/backend/src/cmd/folders/privacy.ts)

```ts
export function assertCanView(viewerId: string, ownerId: string, visibility: Visibility, what = "Папка не найдена"): void {
  if (!canView(viewerId, ownerId, visibility)) throw new HttpError(404, what);
}
```

### Вкладка живёт в адресе

Кнопка «Назад» и ссылки работают сами, а компонент пользуется обычной реактивной переменной.
[useQueryTab.ts](code/frontend/app/composables/useQueryTab.ts)

```ts
return computed<T>({
  get: () => {
    const value = route.query[name];
    return typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T) : fallback;
  },
  set: (value) => {
    if (value === route.query[name] || (value === fallback && route.query[name] === undefined)) return;
    void router.push({ query: { ...route.query, [name]: value === fallback ? undefined : value }, hash: route.hash });
  },
});
```

## Карта кода

### Тир-листы: одна фича от базы до интерфейса

| Файл | Что показывает |
|---|---|
| [tierlists.models.ts](code/backend/src/cmd/tierlists/tierlists.models.ts) | Схема, индексы, лимиты, поле версии |
| [tierlists.service.ts](code/backend/src/cmd/tierlists/tierlists.service.ts) | Права доступа, оптимистичная блокировка, внешние запросы пачками |
| [tierlists.controllers.ts](code/backend/src/cmd/tierlists/tierlists.controllers.ts) | Валидация и OpenAPI-документация из одного zod-описания |
| [tierlist.ts](code/frontend/app/utils/tierlist.ts) | Состояние доски чистыми функциями, без привязки к Vue |
| [TierBoard.vue](code/frontend/app/components/features/tierlists/TierBoard.vue) | Drag-and-drop плюс меню «переместить» для клавиатуры |
| [TierItem.vue](code/frontend/app/components/features/tierlists/TierItem.vue) | Кнопка в редакторе, картинка при просмотре |
| [\[id\].vue](<code/frontend/app/pages/tier-lists/[id].vue>) | Редактор: несохранённые изменения, конфликт версий, состояния загрузки |

### Основа бэкенда

| Файл | Что показывает |
|---|---|
| [app.ts](code/backend/src/app.ts) | Всё закрыто, кроме явного списка; гостевые роуты; единая обработка ошибок |
| [router.ts](code/backend/src/lib/router.ts), [errors.ts](code/backend/src/lib/errors.ts) | Любая ошибка приходит в одном формате `{ message }` |
| [session.ts](code/backend/src/lib/session.ts) | Кто делает запрос: пользователь или гость |
| [cache.ts](code/backend/src/lib/cache.ts) | Кэш в MongoDB: stale-while-revalidate, один запрос к источнику при одновременных промахах |
| [rate-limit.ts](code/backend/src/lib/rate-limit.ts) | Лимиты по адресу и по аккаунту, осторожное доверие к `X-Forwarded-For` |
| [image.ts](code/backend/src/lib/image.ts) | Безопасная обработка загрузок: WebP, без метаданных, защита от «бомб» |
| [feed.service.ts](code/backend/src/cmd/social/feed.service.ts) | Лента с курсорной пагинацией |
| [privacy.ts](code/backend/src/cmd/folders/privacy.ts) | Единственное место, которое решает, кто что видит |

### Поиск и рекомендации

| Файл | Что показывает |
|---|---|
| [search-rank.ts](code/backend/src/cmd/media/search-rank.ts) | Ранжирование смешанной выдачи фильмов и игр: сокращения, русский сленг |
| [title-words.ts](code/backend/src/cmd/media/title-words.ts) | Сравнение названий с поправкой на окончания, «ё» и опечатки |
| [recommend.ts](code/backend/src/cmd/home/recommend.ts) | Подбор по вкусу: жанры, тон, оценки пользователя |
| [ai-fit.ts](code/backend/src/cmd/home/ai-fit.ts) | Проверка рекомендаций моделью: очередь, лимиты, кэш, работа без ИИ |
| [useMediaSearch.ts](code/frontend/app/composables/useMediaSearch.ts) | Поиск по мере ввода: задержка, отмена старых запросов, LRU-кэш |
| [MovieSearch.vue](code/frontend/app/components/features/movie-search/MovieSearch.vue) | Поле поиска с управлением с клавиатуры |

### Вход и модерация

| Файл | Что показывает |
|---|---|
| [oauth.providers.ts](code/backend/src/cmd/auth/oauth.providers.ts) | Три разных протокола и четыре сервиса за одним интерфейсом |
| [oauth.service.ts](code/backend/src/cmd/auth/oauth.service.ts) | Одноразовый `state`, привязка аккаунтов, защита от захвата чужой почты |
| [avatar-check.ts](code/backend/src/cmd/user/avatar-check.ts) | Проверка аватарки моделью: уходит только уменьшенная картинка |
| [avatar-recheck.ts](code/backend/src/cmd/user/avatar-recheck.ts) | Фоновая очередь с повторами, переживающая перезапуск |

### Интерфейс

| Файл | Что показывает |
|---|---|
| [RatingScale.vue](code/frontend/app/components/features/movie/RatingScale.vue) | Шкала оценки: мышь, касание, клавиатура, разный вид на узком экране |
| [QuickStart.vue](code/frontend/app/components/features/home/QuickStart.vue) | Онбординг гостя с рекомендациями на лету |
| [UiModal.vue](code/frontend/app/components/ui/UiModal.vue) | Диалог: фокус, прокрутка, вложенные окна, «шторка» на телефоне |
| [UiPillTabs.vue](code/frontend/app/components/ui/UiPillTabs.vue) | Обобщённые доступные вкладки со скользящей подсветкой |
| [UiImage.vue](code/frontend/app/components/ui/UiImage.vue) | Картинка с плейсхолдером, корректная после SSR |
| [api.ts](code/frontend/app/plugins/api.ts) | Клиент API: токен, истёкшая сессия, запросы во время SSR |
| [useAuthPrompt.ts](code/frontend/app/composables/useAuthPrompt.ts), [guest-actions.client.ts](code/frontend/app/plugins/guest-actions.client.ts) | Действия гостя сохраняются в аккаунт после регистрации |
| [usePagedList.ts](code/frontend/app/composables/usePagedList.ts), [useCursorFeed.ts](code/frontend/app/composables/useCursorFeed.ts) | Подгрузка списков без гонок и дублей |
| [api-error.ts](code/frontend/app/utils/api-error.ts) | Ошибки сервера в понятный человеку текст |

### Тесты

| Файл | Что проверяет |
|---|---|
| [tierlists.test.ts](code/backend/test/tierlists.test.ts) | Доступ, гонка двух сохранений, модерация |
| [oauth.test.ts](code/backend/test/oauth.test.ts) | Вход через сервис и привязка аккаунтов |
| [recommend.test.ts](code/backend/test/recommend.test.ts) | Правила рекомендаций |
| [search-rank.test.ts](code/backend/test/search-rank.test.ts) | Ранжирование на реальных примерах запросов |
| [tierlist.test.ts](code/frontend/test/unit/tierlist.test.ts) | Функции доски тир-листа |
| [tierlists.spec.ts](code/frontend/e2e/tierlists.spec.ts), [responsive.spec.ts](code/frontend/e2e/responsive.spec.ts) | Сценарии в браузере и вёрстка на телефоне |

Комментарии в коде — на английском, интерфейс и тексты ошибок — на русском.

## Лендинг

Презентация открыта по адресу https://nashapolka.ru/landing. Её исходник — в папке [`landing/`](landing), это один
HTML-файл без сборки. Локально: `node serve.mjs`, затем http://localhost:4173.
