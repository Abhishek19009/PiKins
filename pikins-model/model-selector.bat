@echo off
setlocal
cd /d "%~dp0"
title Cosmic PiKins - Model selector

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js 24 or newer, then run this file again.
  pause
  exit /b 1
)
node -e "if(Number(process.versions.node.split('.')[0])<24){console.error('Node.js 24 or newer is required.');process.exit(1)}"
if errorlevel 1 goto failed

if not exist "..\node_modules\@earendil-works\pi-ai\package.json" (
  echo Installing app dependencies for model discovery...
  pushd ".."
  call npm ci --no-fund
  if errorlevel 1 (
    popd
    goto failed
  )
  popd
)
if not exist "node_modules\wrangler\bin\wrangler.js" (
  echo Installing Worker deployment tools...
  call npm ci --no-fund
  if errorlevel 1 goto failed
)
if not exist "..\dist\main\providers\inferx.js" goto build
if not exist "..\dist\main\providers\inception.js" goto build
goto launch

:build
echo Building app provider adapters...
pushd ".."
call npm run build
if errorlevel 1 (
  popd
  goto failed
)
popd

:launch
node operator\server.mjs
if errorlevel 1 goto failed
exit /b 0

:failed
echo.
echo The model selector could not start. Review the error above.
pause
exit /b 1
