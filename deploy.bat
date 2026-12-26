@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo === Змінені файли ===
git status --short

echo.
echo === Коміт і пуш у main (Vercel задеплоїть сам) ===
git add index.html catalog.js tire.html
git commit -m "Add language switcher: ru/de (index), uk/ru/de (tire)" -m "Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>" -m "Claude-Session: https://claude.ai/code/session_01WaoPfSNtqP3SwKKSTiN6ym"
if errorlevel 1 (
  echo Коміт не створено. Перевірте вивід вище.
  pause
  exit /b 1
)
git push origin main

echo.
echo Готово. Статус деплою: https://vercel.com/romans-projects-9aefc588/wheel_ads
pause
