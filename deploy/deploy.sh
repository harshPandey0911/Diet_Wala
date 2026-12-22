#!/usr/bin/env bash
set -e

REPO_DIR="/root/Diet_Wala"
WEB_DIR="/var/www/Diet_Wala"

echo "==> Pulling latest code..."
cd "$REPO_DIR"
git pull

echo "==> Building Frontend..."
cd "$REPO_DIR/Frontend"
npm run build

echo "==> Updating Nginx web root ($WEB_DIR)..."
mkdir -p "$WEB_DIR"
rm -rf "$WEB_DIR/assets"
cp -rf "$REPO_DIR/Frontend/dist/"* "$WEB_DIR/"

echo "==> Reloading Nginx..."
systemctl reload nginx

echo "==> Restarting PM2 services..."
pm2 restart all

echo "==> Done! Live index.html:"
ls -l "$WEB_DIR/index.html"
