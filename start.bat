@echo off
title YoHe-OHa Backend Server
echo ==============================================
echo  Starting YoHe-OHa Database and Backend Server
echo ==============================================

cd /d "%~dp0"

echo [1/2] Khoi dong Database PostgreSQL qua Docker...
docker compose up -d

echo [2/2] Khoi dong NestJS Backend (che do Dev Watch)...
npm run start:dev

pause
