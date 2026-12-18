@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
where node >nul 2>nul || goto :node
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||a===22&&b>=19?0:1)" || goto :node
if not exist .env (
 echo Missing .env - see README.md
 goto :fail
)
if not exist node_modules\.bin\tsc.cmd goto :install
if not exist node_modules\tweetnacl\nacl-fast.js goto :install
if not exist node_modules\node-forge\lib\forge.js goto :install
if not exist node_modules\fflate\package.json goto :install
if not exist node_modules\@types\node-forge\index.d.ts goto :install
if exist node_modules\@fontsource-variable\manrope\files\manrope-latin-wght-normal.woff2 goto :build
:install
 call npm ci --include=dev --no-audit --no-fund || goto :fail
:build
call npm run build || goto :fail
node --disable-warning=ExperimentalWarning dist\server\main.js
if errorlevel 1 goto :fail
exit /b 0
:node
echo Node.js 22.19 or newer is required.
:fail
pause
exit /b 1
