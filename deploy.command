#!/bin/bash
# =============================================================================
#  deploy.command — коміт і пуш WheelAds у GitHub (macOS).
#  Vercel після пуша в main задеплоїть сайт сам.
#
#  Одноразово в Терміналі:  chmod +x deploy.command
#  Запуск: двічі клацнути в Finder або  ./deploy.command
# =============================================================================

cd "$(dirname "$0")" || exit 1

echo "=== Змінені файли ==="
git status --short

echo ""
echo "=== Коміт і пуш у main ==="
git add index.html catalog.js tire.html wheel_db.json

if git diff --cached --quiet; then
  echo "Немає змін для коміту."
else
  git commit \
    -m "Update site: language switcher, wheel compatibility DB" \
    -m "Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>" \
    -m "Claude-Session: https://claude.ai/code/session_01WaoPfSNtqP3SwKKSTiN6ym" \
    || { echo "Коміт не створено. Перевірте вивід вище."; read -r -p "Enter для виходу..."; exit 1; }
  git push origin main
fi

echo ""
echo "Статус деплою: https://vercel.com/romans-projects-9aefc588/wheel_ads"
read -r -p "Enter для виходу..."
