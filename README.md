# Полка

Сервис оценок фильмов, сериалов, аниме и игр: поиск, оценки от 1 до 10, списки и папки, подробные обзоры, лента друзей, рекомендации, тир-листы, достижения, поддержка и админка.

**[Открыть сайт](https://nashapolka.ru)** · **[Презентация](https://nashapolka.ru/landing)** · **[Примеры кода](#примеры-кода)**

| Поиск, который прощает опечатки | Рекомендации ещё до регистрации |
|---|---|
| ![Поиск фильма с опечаткой](preview/search.gif) | ![Гость отмечает фильмы и получает подборку](preview/quickstart.gif) |
| **Оценки и статусы** | **Тир-листы с перетаскиванием** |
| ![Статус и оценка фильма](preview/rate.gif) | ![Постеры перетаскивают по уровням](preview/tierlist.gif) |

## Что внутри проекта

- **4 типа контента** (фильмы, сериалы, аниме, игры) в одном поиске и профиле.
- **8 внешних источников** (TMDB, RAWG, Steam, DeepL, Кинопоиск, Shikimori, Wikidata, YouTube) + резервный локальный переводчик **LibreTranslate** (en ↔ ru).
- **4 способа входа** через OAuth/OpenID: Google, Discord, Steam и Telegram (плюс почта и пароль).
- **ИИ на Groq** помогает отбирать рекомендации и проверять аватарки в фоне, не задерживая загрузку страниц.
- **730+ тестов бэкенда** на реальной PostgreSQL (Vitest + Supertest), плюс Vitest и Playwright на фронтенде.
- **Адаптивный интерфейс** от 320 px до 4K.

> В этом репозитории лежит небольшая выборка файлов (12 штук) для знакомства с кодом — без лишних папок и зависимостей. Часть импортов ведёт к модулям основного проекта, поэтому код предназначен для чтения, а не для запуска.

## Стек

| Часть | Технологии |
|---|---|
| Фронтенд | Nuxt 4 (SSR), Vue 3, TypeScript, Tailwind CSS 4, vue-draggable-plus |
| Бэкенд | Node.js 24, NestJS 12 (Express), PostgreSQL 17, Prisma 6, Zod, `@nestjs/swagger` |
| Перевод и ИИ | DeepL + LibreTranslate (резервный), Groq |
| Тесты | Vitest, Supertest, Playwright |
| Инфраструктура | Docker Compose, Nginx (HTTPS, защита от ботов), SSH-прокси-туннель |

## Как устроено

```
Браузер ──► Nginx ──► Nuxt 4 (SSR) ⇄ NestJS API ⇄ PostgreSQL 17 (Prisma)
                                         │
                                         ├─► внешние каталоги (TMDB, RAWG, Steam…)
                                         ├─► перевод (DeepL → LibreTranslate)
                                         └─► фоновые задачи (Groq)
```

```
code/
├── backend/
│   └── src/
│       ├── common/
│       │   ├── auth/auth.guard.ts                  проверка доступа и гостевого режима
│       │   └── errors/all-exceptions.filter.ts     единый формат ошибок { message }
│       ├── infrastructure/
│       │   └── cache/cache.service.ts              кэш в PostgreSQL (stale-while-revalidate)
│       └── modules/
│           ├── folders/privacy.ts                  единое правило видимости (404 вместо 403)
│           ├── media/translate.service.ts          гибридный перевод DeepL → LibreTranslate
│           └── tierlists/
│               ├── tierlists.controller.ts         эндпоинты с Zod-валидацией и Swagger
│               └── tierlists.service.ts            логика и защита от перезаписи
└── frontend/
    └── app/
        ├── composables/
        │   ├── useQueryTab.ts                      вкладка в адресной строке
        │   └── useMediaSearch.ts                   живой поиск с задержкой и отменой запросов
        ├── utils/tierlist.ts                       чистые функции для доски тир-листа
        └── components/features/
            ├── movie/RatingScale.vue               шкала оценки 1–10
            └── tierlists/TierBoard.vue             доска с drag-and-drop и меню для клавиатуры
```

## Примеры кода

### Кэш без ожидания внешнего API

Если запись устарела, пользователь сразу получает старое значение, а свежее обновляется в фоне.
[cache.service.ts](code/backend/src/infrastructure/cache/cache.service.ts)

```ts
const hit = await this.postgres.find(key);
if (!hit) return this.loadAndStore(key, ttlSeconds, staleSeconds, load);

if (hit.freshUntil && hit.freshUntil.getTime() <= Date.now()) {
  void this.loadAndStore(key, ttlSeconds, staleSeconds, load).catch((error: unknown) =>
    this.logger.error("Background cache refresh failed, serving the old value", error),
  );
}
return hit.value as T;
```

### Два сохранения не затирают друг друга

Версия записи участвует в условии обновления: если тир-лист уже сохранили в другом окне, второй запрос получит `409`.
[tierlists.service.ts](code/backend/src/modules/tierlists/tierlists.service.ts)

```ts
const result = await this.db.tierList.updateMany({
  where: { id: list.id, userId, version: input.version },
  data: {
    title: input.title,
    description: input.description,
    visibility: input.visibility,
    tiers: input.tiers as unknown as Prisma.InputJsonValue,
    placements: placements as unknown as Prisma.InputJsonValue,
    version: { increment: 1 },
    updatedAt: new Date(),
  },
});
if (result.count === 0) throw new HttpError(409, "Тир-лист изменён в другом окне. Обновите страницу.");
```

### Приватность в одном месте

Если у пользователя нет доступа к чужой папке или списку, API возвращает `404`, а не `403` — чтобы не подтверждать, что запись существует.
[privacy.ts](code/backend/src/modules/folders/privacy.ts)

```ts
export function assertCanView(viewerId: string, ownerId: string, visibility: Visibility, what = "Папка не найдена"): void {
  if (!canView(viewerId, ownerId, visibility)) throw new HttpError(404, what);
}
```

### Вкладка живёт в адресе

Кнопка «Назад», обновление страницы и прямые ссылки работают автоматически.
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

## Лендинг

Презентация доступна по адресу https://nashapolka.ru/landing. Исходник — в папке [`landing/`](landing) (один HTML-файл без сборки).

Локально можно посмотреть так:

```bash
node serve.mjs
# откроется http://localhost:4173
```
