# Зевок

Бесплатный разбор шахматных партий в браузере: ник chess.com, ссылка lichess или PGN → оценка каждого хода, объяснения и тренировка на своих ошибках. Можно разобрать сразу много партий и посмотреть статистику. Сервера нет: Stockfish 19 (lite) считает на устройстве; список партий и разборы хранятся в браузере (IndexedDB) и привязаны к адресу сайта.

```
npm install
npm run dev                      # http://localhost:5173
npm run build                    # статический сайт в dist/
npm test                         # логика
npm run build && node test/e2e.mjs         # разбор и тренировка в headless-браузере
npm run build && node test/e2e-stats.mjs   # фильтр, пакетный разбор, статистика
```

- Метки ходов ставит `classify` в `src/review.ts` по потере шансов на победу: 5 / 10 / 20 п.п. для неточности, ошибки и зевка. «Блестящий» - своя эвристика (жертва от двух пешек, после которой позиция держится), с chess.com совпадать будет не всегда.
- Дебюты: [lichess-org/chess-openings](https://github.com/lichess-org/chess-openings) (CC0), сборка через `scripts/build-book.mjs`.
- Stockfish и Chessground под GPL-3.0, поэтому и проект под GPL-3.0-or-later: если публиковать, то с исходниками.
