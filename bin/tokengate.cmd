@echo off
rem Windows shim so `tokengate ...` works without typing the full path.
setlocal
node "%~dp0..\src\cli.js" %*
exit /b %ERRORLEVEL%
