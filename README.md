# Sweek

Кроссплатформенный (Linux + Windows) минималистичный VPN и SOCKS5 прокси-клиент на **Tauri v2 (Rust + React)** со встроенным ядром **sing-box**.

## Возможности

- **SOCKS5 из коробки:** добавление вручную или по строке (`ip:port:user:pass` и `socks5://user:pass@ip:port#Name`, включая массовую вставку), встроенный тест пинга, выходного IP и страны.
- **Два режима перехвата:** `TUN (Весь ПК)` и `System Proxy` (GNOME/KDE на Linux, Реестр + WinINet на Windows) с автоматической очисткой при выходе.
- **Гибкие правила:** `Rule` (собственные **Whitelist** и **Blacklist** по доменам/маскам/IP) и `Global` (чистый прокси).
- **Portable без докачек:** ядро `sing-box` и шрифты вшиты в сборку; в portable-режиме все данные хранятся в локальной папке `data/`.
- **Автообновление через GitHub Releases:** при наличии интернета автоматически проверяет новые релизы в репозитории и обновляется.

## Скачать

Готовые сборки (4 файла) публикуются в [GitHub Releases](https://github.com/woutype/sweek/releases):
- `Sweek-Linux-x64.deb` — установщик для Debian / Ubuntu
- `Sweek-Linux-x64-Portable.AppImage` — портативная версия для Linux
- `Sweek-Windows-x64-Setup.exe` — установщик для Windows
- `Sweek-Windows-x64-Portable.zip` — портативная версия для Windows

## Локальная сборка

```bash
python3 scripts/fetch-sing-box.py
npm install
npm run tauri dev      # запуск в режиме разработки
npx tauri build        # релизная сборка
```
