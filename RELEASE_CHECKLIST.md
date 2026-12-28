# Чек-лист перед релизом Sweek (2 минуты)

## 1. Автопроверки (локально)
- [ ] `npx tsc --noEmit` — 0 ошибок.
- [ ] `npm run test:parser` — все тесты парсера зелёные.
- [ ] `npm run build` — сборка без ошибок.
- [ ] `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` — 0 предупреждений.
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml` — все тесты (включая живой запуск `sing-box run`) зелёные.

## 2. Ручная проверка в живом приложении
- [ ] Включить **TUN** → открыть `google.com`, `youtube.com` и `gemini.google.com` в **Google Chrome** (проверка, что нет `ERR_CONNECTION_RESET` и `ERR_QUIC_PROTOCOL_ERROR`).
- [ ] Настройки → **Тест утечек** → уведомление появляется в нижнем правом углу, не обрезается, IP соответствует прокси.
- [ ] Переключить VPN **горячей клавишей** → HUD выезжает сразу со спиннером «Подключение...» и плавно переходит в «Подключён» в выбранном углу экрана (на Linux Wayland не по центру).
- [ ] Выйти из приложения (через трей) → убедиться, что `sing-box` завершён и системный прокси сброшен.

## 3. Релиз
- [ ] Поднять версию одинаково в `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`.
- [ ] Поставить тег `vX.Y.Z` и запушить только когда все пункты выше пройдены.
